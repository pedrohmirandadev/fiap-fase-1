variable "cluster_name" {
  description = "Nome do cluster kind (o contexto do kubectl será kind-<nome>)."
  type        = string
  default     = "oficina"
}

variable "node_image" {
  description = "Imagem kindest/node (versão do Kubernetes). Nulo usa a versão padrão do provider."
  type        = string
  default     = null
}

variable "worker_count" {
  description = "Quantidade de nós worker além do control-plane."
  type        = number
  default     = 1

  validation {
    condition     = var.worker_count >= 0 && var.worker_count <= 3
    error_message = "Use entre 0 e 3 workers no cluster local."
  }
}

variable "api_node_port" {
  description = "NodePort do Service da API publicado em 127.0.0.1 no host."
  type        = number
  default     = 30080
}

variable "mailpit_node_port" {
  description = "NodePort da interface web do Mailpit publicado em 127.0.0.1 no host."
  type        = number
  default     = 30025
}

variable "namespace" {
  description = "Namespace da aplicação e do banco de dados."
  type        = string
  default     = "oficina"
}

variable "metrics_server_chart_version" {
  description = "Versão do chart do metrics-server, necessário para o HPA."
  type        = string
  default     = "3.13.0"
}

variable "postgres_image" {
  description = "Imagem do PostgreSQL."
  type        = string
  default     = "postgres:17-alpine"
}

variable "db_name" {
  description = "Nome do banco da aplicação."
  type        = string
  default     = "oficina"
}

variable "db_user" {
  description = "Usuário do banco da aplicação."
  type        = string
  default     = "oficina"
}

variable "db_password" {
  description = "Senha do banco. Nula gera uma senha aleatória guardada no state e no Secret postgres-credentials."
  type        = string
  default     = null
  sensitive   = true
}

variable "db_storage_size" {
  description = "Tamanho do volume persistente do PostgreSQL."
  type        = string
  default     = "1Gi"
}
