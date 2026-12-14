import { describe, expect, it, mock } from 'bun:test';
import { createHttpEnvironment } from './support/http-environment';

type Json = Record<string, any>;
const root = new URL('../k8s/', import.meta.url);

/** Lê um manifesto; arquivos com vários documentos (---) retornam todos. */
async function documents(file: string): Promise<Json[]> {
  const parsed = Bun.YAML.parse(await Bun.file(new URL(file, root)).text()) as Json | Json[];
  return Array.isArray(parsed) ? parsed : [parsed];
}
async function kustomization(folder: string) {
  const [config] = await documents(`${folder}kustomization.yaml`);
  const resources = (await Promise.all((config!.resources as string[]).map(file => documents(`${folder}${file}`)))).flat();
  return { config: config!, resources };
}
const application = await kustomization('');
const loadTest = await kustomization('load-test/');
const everything = [...application.resources, ...loadTest.resources];
const find = (kind: string, name: string) => {
  const resource = everything.find(item => item.kind === kind && item.metadata.name === name);
  if (!resource) throw new Error(`${kind}/${name} não está nos manifestos`);
  return resource;
};
const podSpec = (workload: Json) => workload.spec.template.spec as Json;
const workloads = everything.filter(item => ['Deployment', 'Job'].includes(item.kind));
const containers = workloads.flatMap(workload => (podSpec(workload).containers as Json[]).map(container => ({ workload, container })));

/** Objetos criados pelo Terraform, fora da pasta k8s. */
const terraformSecret = { name: 'postgres-credentials', keys: ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB'] };
const keysOf = (kind: 'ConfigMap' | 'Secret', name: string) => {
  if (kind === 'Secret' && name === terraformSecret.name) return terraformSecret.keys;
  const resource = find(kind, name);
  return Object.keys(resource.data ?? resource.stringData);
};

describe('Manifestos do Kubernetes', () => {
  it('kustomization inclui todos os manifestos da pasta, no mesmo namespace', async () => {
    for (const [folder, { config }] of [['', application], ['load-test/', loadTest]] as const) {
      const files = [...new Bun.Glob('*.yaml').scanSync(new URL(folder, root).pathname)].filter(file => file !== 'kustomization.yaml');
      expect([...config.resources].sort((a: string, b: string) => a.localeCompare(b))).toEqual(files.sort((a, b) => a.localeCompare(b)));
      expect(config.namespace).toBe('oficina');
    }
    const identities = everything.map(item => `${item.kind}/${item.metadata.name}`);
    expect(new Set(identities).size).toBe(identities.length);
  });

  it('HPA escala o Deployment da API por CPU e memória, que declara os recursos medidos', () => {
    const { spec } = find('HorizontalPodAutoscaler', 'oficina-api');
    const deployment = find(spec.scaleTargetRef.kind, spec.scaleTargetRef.name);
    expect(spec.scaleTargetRef.apiVersion).toBe(deployment.apiVersion);
    expect(deployment.spec.replicas).toBeUndefined();
    expect(spec.minReplicas).toBeGreaterThanOrEqual(2);
    expect(spec.maxReplicas).toBeGreaterThan(spec.minReplicas);
    const measured = spec.metrics.map((metric: Json) => metric.resource.name);
    expect(measured).toEqual(['cpu', 'memory']);
    for (const container of podSpec(deployment).containers) for (const resource of measured) expect(container.resources.requests[resource]).toBeTruthy();
  });

  it('Services apontam para pods e portas existentes', () => {
    const services = everything.filter(item => item.kind === 'Service');
    expect(services.map(service => service.metadata.name)).toEqual(['mailpit', 'oficina-api']);
    for (const service of services) {
      const target = workloads.find(workload => workload.kind === 'Deployment'
        && Object.entries(service.spec.selector).every(([label, value]) => workload.spec.template.metadata.labels[label] === value))!;
      expect(target.metadata.name).toBe(service.metadata.name);
      const ports = podSpec(target).containers.flatMap((container: Json) => container.ports);
      for (const port of service.spec.ports) expect(ports.find((item: Json) => item.name === port.targetPort)?.containerPort).toBe(port.port);
    }
    for (const deployment of workloads.filter(item => item.kind === 'Deployment')) expect(deployment.spec.template.metadata.labels).toMatchObject(deployment.spec.selector.matchLabels);
  });

  it('toda configuração referenciada existe e cobre as variáveis exigidas pela API', () => {
    for (const { container } of containers) {
      const available = new Set<string>();
      for (const source of container.envFrom ?? []) {
        const [kind, name] = source.configMapRef ? ['ConfigMap', source.configMapRef.name] as const : ['Secret', source.secretRef.name] as const;
        for (const key of keysOf(kind, name)) available.add(key);
      }
      for (const variable of container.env ?? []) {
        const { configMapKeyRef, secretKeyRef } = variable.valueFrom ?? {};
        if (configMapKeyRef) expect(keysOf('ConfigMap', configMapKeyRef.name)).toContain(configMapKeyRef.key);
        if (secretKeyRef) expect(keysOf('Secret', secretKeyRef.name)).toContain(secretKeyRef.key);
        // O Kubernetes só expande $(VAR) de variáveis declaradas antes ou vindas de envFrom.
        for (const [, reference] of String(variable.value ?? '').matchAll(/\$\((\w+)\)/g)) expect([...available]).toContain(reference!);
        available.add(variable.name);
      }
      if (container.image === 'oficina-api') {
        expect([...available]).toEqual(expect.arrayContaining(['DATABASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'JWT_SECRET', 'QUOTE_WEBHOOK_TOKEN', 'HOST', 'PORT', 'CORS_ORIGIN', 'PUBLIC_API_URL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'MAIL_FROM']));
      }
    }
    const { data } = find('ConfigMap', 'oficina-api-config');
    const api = podSpec(find('Deployment', 'oficina-api')).containers[0];
    expect(Number(data.PORT)).toBe(api.ports[0].containerPort);
    const mail = find('Service', data.SMTP_HOST);
    expect(mail.spec.ports.map((port: Json) => port.port)).toContain(Number(data.SMTP_PORT));
    expect(Object.keys(data).filter(key => /PASSWORD|SECRET|TOKEN/.test(key))).toEqual([]);
  });

  it('nomes e portas combinam com os recursos criados pelo Terraform', async () => {
    const infra = (file: string) => Bun.file(new URL(`../infra/${file}`, root)).text();
    const [database, variables] = await Promise.all([infra('database.tf'), infra('variables.tf')]);
    expect(database).toContain(`name      = "${terraformSecret.name}"`);
    for (const key of terraformSecret.keys) expect(database).toMatch(new RegExp(`${key}\\s+=`));
    expect(database).toContain(`name      = "${find('ConfigMap', 'oficina-api-config').data.DB_HOST}"`);
    for (const [variable, service] of [['api_node_port', 'oficina-api'], ['mailpit_node_port', 'mailpit']] as const) {
      const [, value] = new RegExp(`variable "${variable}" \\{[^}]*default\\s+=\\s+(\\d+)`).exec(variables)!;
      expect(find('Service', service).spec.ports.map((port: Json) => port.nodePort)).toContain(Number(value));
    }
  });

  it('API e migração rodam sem privilégios, com limites e verificações de saúde em rotas reais', async () => {
    for (const { workload, container } of containers.filter(item => item.container.image === 'oficina-api')) {
      expect(podSpec(workload).securityContext).toMatchObject({ runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } });
      expect(container.securityContext).toEqual({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
    }
    for (const { container } of containers) expect(container.resources).toMatchObject({ requests: { cpu: expect.any(String), memory: expect.any(String) }, limits: { cpu: expect.any(String), memory: expect.any(String) } });
    const api = podSpec(find('Deployment', 'oficina-api')).containers[0];
    const http = await createHttpEnvironment();
    for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) expect((await http.request('GET', api[probe].httpGet.path)).status).toBe(200);
    expect([api.livenessProbe.httpGet.path, api.readinessProbe.httpGet.path]).toEqual(['/health/live', '/health']);
  });

  it('Job de migração usa comandos que existem no package.json', async () => {
    const { scripts } = await Bun.file(new URL('../package.json', root)).json();
    const job = find('Job', 'oficina-db-migrate');
    const commands = [...(podSpec(job).containers[0].command as string[]).join(' ').matchAll(/bun run ([\w:]+)/g)].map(match => match[1]!);
    expect(commands).toEqual(['db:migrate', 'db:seed']);
    for (const command of commands) expect(scripts).toHaveProperty([command]);
  });
});

describe('Teste de carga do HPA (k6)', () => {
  it('gera ordens de serviço que a API aceita', async () => {
    const http = await createHttpEnvironment();
    const service = await http.json('POST', '/services', { name: 'Revisão', priceCents: 10000, estimatedMinutes: 60 }, 201);
    // O k6 é síncrono: a resposta é simulada e cada requisição gravada é enviada depois à API em memória.
    const sent: Array<{ method: string; path: string; body?: string; headers: Record<string, string> }> = [];
    const record = (method: string, url: string, body: string | undefined, { headers = {} }: { headers?: Record<string, string> } = {}) => {
      const path = url.replace('http://api.test', '');
      sent.push({ method, path, body, headers });
      const payload: Json = path.endsWith('/auth/login') ? { token: http.token } : path.endsWith('/services') ? [{ id: service.id }] : { id: 1 };
      return { status: method === 'POST' && path.endsWith('/work-orders') ? 201 : 200, json: (key?: string) => key ? payload[key] : payload };
    };
    mock.module('k6/http', () => ({ default: {
      get: (url: string, options?: object) => record('GET', url, undefined, options),
      post: (url: string, body: string, options?: object) => record('POST', url, body, options)
    } }));
    mock.module('k6', () => ({ check: (value: unknown, checks: Record<string, (value: unknown) => boolean>) => Object.values(checks).every(verify => verify(value)), sleep: () => {} }));
    const scope = globalThis as Json;
    scope.__ENV = { API_URL: 'http://api.test', ADMIN_EMAIL: http.admin.email, ADMIN_PASSWORD: 'senha-do-teste', PEAK_VUS: '10', HOLD: '5s' };
    try {
      const script = await import(new URL('load-test/script.js', root).href);
      expect(script.options.stages.map((stage: Json) => stage.target)).toEqual([5, 10, 10, 0]);
      expect(script.options.stages[2].duration).toBe('5s');
      const data = script.setup();
      expect(JSON.parse(sent[0]!.body!)).toEqual({ email: http.admin.email, password: 'senha-do-teste' });
      sent.length = 0;
      for (let iteration = 0; iteration < 20; iteration++) script.default(data);
    } finally { delete scope.__ENV; }
    expect(sent).toHaveLength(60);
    for (const { method, path, body, headers } of sent) {
      const response = await http.app.handle(new Request(`http://localhost${path}`, { method, headers, body }));
      expect({ path, status: response.status }).toEqual({ path, status: method === 'POST' ? 201 : 200 });
    }
    const job = find('Job', 'oficina-load-test');
    const [generator] = loadTest.config.configMapGenerator;
    expect(podSpec(job).volumes[0].configMap.name).toBe(generator.name);
    expect(generator.files).toEqual(['script.js']);
    expect(podSpec(job).containers[0].args.at(-1)).toBe('/scripts/script.js');
  });
});
