// Pico de ordens de serviço: cada iteração abre uma OS com cliente e veículo novos,
// consulta o status e lista a fila ativa. Usado para demonstrar o HPA.
import http from 'k6/http';
import { check, sleep } from 'k6';

const API = __ENV.API_URL || 'http://oficina-api:3000';
const PEAK = Number(__ENV.PEAK_VUS || 40);

export const options = {
  stages: [
    { duration: '30s', target: Math.ceil(PEAK / 2) },
    { duration: '30s', target: PEAK },
    { duration: __ENV.HOLD || '3m', target: PEAK },
    { duration: '30s', target: 0 }
  ],
  thresholds: { http_req_failed: ['rate<0.05'] }
};

const digits = count => Array.from({ length: count }, () => Math.floor(Math.random() * 10));
const letter = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));

function cpf() {
  const base = digits(9);
  const check = values => ((values.reduce((sum, value, index) => sum + value * (values.length + 1 - index), 0) * 10) % 11) % 10;
  const first = check(base);
  return [...base, first, check([...base, first])].join('');
}

const plate = () => `${letter()}${letter()}${letter()}${digits(1)[0]}${letter()}${digits(2).join('')}`;

export function setup() {
  const login = http.post(`${API}/api/v1/auth/login`, JSON.stringify({ email: __ENV.ADMIN_EMAIL, password: __ENV.ADMIN_PASSWORD }), { headers: { 'content-type': 'application/json' } });
  check(login, { 'login 200': response => response.status === 200 });
  const headers = { authorization: `Bearer ${login.json('token')}`, 'content-type': 'application/json' };
  const services = http.get(`${API}/api/v1/services`, { headers }).json();
  return { headers, serviceId: services[0].id };
}

export default function ({ headers, serviceId }) {
  const document = cpf();
  const created = http.post(`${API}/api/v1/work-orders`, JSON.stringify({
    customer: { name: `Cliente carga ${document.slice(0, 4)}`, document, email: `carga${document}@example.test` },
    vehicle: { plate: plate(), brand: 'Fiat', model: 'Argo', year: 2023 },
    complaint: 'Revisão em horário de pico',
    items: [{ type: 'SERVICE', id: serviceId, quantity: 1 }]
  }), { headers, tags: { name: 'abrir OS' } });
  check(created, { 'OS criada': response => response.status === 201 });
  if (created.status === 201) {
    http.get(`${API}/api/v1/work-orders/${created.json('id')}/status`, { headers, tags: { name: 'status OS' } });
  }
  http.get(`${API}/api/v1/work-orders?limit=20`, { headers, tags: { name: 'listar OS' } });
  sleep(0.2);
}
