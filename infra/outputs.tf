output "cluster_name" {
  description = "Nome do cluster kind."
  value       = kind_cluster.this.name
}

output "kubectl_context" {
  description = "Contexto do kubectl criado para o cluster."
  value       = "kind-${kind_cluster.this.name}"
}

output "kubeconfig_path" {
  description = "Arquivo kubeconfig atualizado pelo provider."
  value       = kind_cluster.this.kubeconfig_path
}

output "namespace" {
  description = "Namespace da aplicação."
  value       = kubernetes_namespace_v1.app.metadata[0].name
}

output "database_host" {
  description = "Endereço interno do PostgreSQL no cluster."
  value       = "${kubernetes_service_v1.postgres.metadata[0].name}.${kubernetes_namespace_v1.app.metadata[0].name}.svc.cluster.local"
}

output "database_secret" {
  description = "Secret com POSTGRES_DB, POSTGRES_USER e POSTGRES_PASSWORD."
  value       = kubernetes_secret_v1.postgres.metadata[0].name
}

output "api_url" {
  description = "URL da API depois do deploy dos manifestos em k8s/."
  value       = "http://localhost:${var.api_node_port}"
}

output "mailpit_url" {
  description = "Caixa de e-mails de demonstração."
  value       = "http://localhost:${var.mailpit_node_port}"
}
