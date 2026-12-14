export type Role = 'viewer' | 'developer' | 'devops' | 'admin';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  is_active: boolean;
  created_at: string;
}

export interface Project {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  config_path: string;
  source_path: string;
  runtime_language: string;
  runtime_version: string;
  package_manager: string;
  repository: string;
  deployment_target?: 'compose' | 'kubernetes';
  config_json: Record<string, any>;
  created_at: string;
  updated_at: string;
  build_count?: number;
  deployment_count?: number;
}

export interface EnvironmentConfig {
  id: string;
  project_id: string;
  name: 'development' | 'staging' | 'production';
  base_url: string | null;
  compose_project_name: string;
  requires_approval: boolean;
  config_overrides: Record<string, any>;
  secret_refs: string[];
  updated_at: string;
}

export interface BuildRecord {
  id: string;
  project_id: string;
  project_name?: string;
  project_slug?: string;
  job_id: string | null;
  tag: string;
  image_reference: string;
  deployment_target?: 'compose' | 'kubernetes';
  image_id: string | null;
  repo_digests: string[];
  runtime: string;
  status: string;
  duration_ms: number | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface DeploymentRecord {
  id: string;
  release_id: string;
  project_id: string;
  project_name?: string;
  project_slug?: string;
  environment_id: string;
  environment_name?: string;
  job_id: string | null;
  tag: string;
  image_reference: string;
  deployment_target?: 'compose' | 'kubernetes';
  image_id: string | null;
  previous_image_reference: string | null;
  previous_image_id: string | null;
  status: string;
  stage: string;
  health_result: any;
  duration_ms: number | null;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface RollbackRecord {
  id: string;
  rollback_id: string;
  deployment_id: string;
  project_id: string;
  project_name?: string;
  project_slug?: string;
  environment_name?: string;
  job_id: string | null;
  failed_image_reference: string | null;
  target_image_reference: string | null;
  target_image_id: string | null;
  outcome: string;
  health_result: any;
  duration_ms: number | null;
  error_message: string | null;
  created_at: string;
}

export interface JobRecord {
  id: string;
  project_id: string | null;
  project_name?: string | null;
  project_slug?: string | null;
  type: string;
  status: string;
  payload: Record<string, any>;
  result: any;
  error_message: string | null;
  requested_by_email?: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface JobLogEntry {
  id: number;
  job_id: string;
  job_type?: string;
  job_status?: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  source: string;
  message: string;
  created_at: string;
}

export interface ApprovalRecord {
  id: string;
  job_id: string;
  resource_type: string;
  resource_id: string | null;
  environment: string;
  action: string;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';
  job_type?: string;
  job_payload?: Record<string, any>;
  requested_by_email?: string;
  reviewed_by_email?: string;
  review_note?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface InfrastructureRun {
  id: string;
  project_id: string | null;
  environment: string;
  provider: string;
  action: string;
  target: string | null;
  job_id: string | null;
  status: string;
  requires_approval: boolean;
  summary: any;
  created_by_email?: string;
  created_at: string;
  updated_at: string;
}

export interface AuditLogEntry {
  id: number;
  user_id: string | null;
  user_email?: string | null;
  user_role?: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  status: string;
  ip_address: string | null;
  metadata: Record<string, any>;
  created_at: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
}
