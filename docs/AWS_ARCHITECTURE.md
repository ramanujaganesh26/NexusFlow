# AWS Deployment Architecture

Terraform definitions are provided in `infra/terraform/`. **No cloud resources are provisioned automatically.**

## Selected Cost-Conscious Architecture

Instead of running an EKS control plane (\$73/month fixed overhead), NexusFlow uses **Amazon ECS on AWS Fargate** paired with managed data services:

- **Amazon S3 + CloudFront (OAC)**: Serves the static React/Vite bundle globally with HTTPS redirect and SPA 404 fallback.
- **Application Load Balancer (ALB)**: Routes `/api/*` and `/graphql` to ECS Fargate API tasks, with `idle_timeout = 3600` for SSE streams.
- **Amazon ECS Fargate**:
  - `api` service (`0.25 vCPU / 512 MB`)
  - `worker` service (`0.5 vCPU / 1024 MB`, independently scalable via `worker_desired_count` or queue alarms)
- **Amazon ECR**: Stores immutable, vulnerability-scanned API/Worker images.
- **Amazon RDS for PostgreSQL (`db.t4g.micro`)** & **Amazon ElastiCache for Redis (`cache.t4g.micro`)**: Placed in private subnets (`publicly_accessible = false`), reachable only from ECS task security groups.
- **AWS Secrets Manager & CloudWatch Logs**: Stores `DATABASE_URL` and `JWT_SECRET` with least-privilege ECS execution IAM policy.

## Estimated Monthly Staging Cost (us-east-1, Indicative)

Assumptions: 1 API task (24/7), 2 Worker tasks (24/7), single-AZ `db.t4g.micro` + 20GB gp3, single-node `cache.t4g.micro`, low staging traffic (<10 GB/mo).

| Resource | Configuration | Est. Monthly Cost |
|---|---|---|
| ECS Fargate (API) | 0.25 vCPU, 0.5 GB × 730h | ~\$9 |
| ECS Fargate (Workers ×2) | 2 × (0.5 vCPU, 1 GB × 730h) | ~\$36 |
| RDS PostgreSQL | `db.t4g.micro` Single-AZ + 20 GB | ~\$15 |
| ElastiCache Redis | `cache.t4g.micro` | ~\$12 |
| Application Load Balancer | 1 ALB + minimal LCU | ~\$18 |
| S3 + CloudFront + CloudWatch + Secrets | Low staging volume | ~\$3 |
| **Total Estimated Staging** | | **~\$93 / month** |

## Deployment Steps (When Authorized)

```powershell
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
# Only run apply after explicit review & secret population in AWS Secrets Manager:
# terraform apply
```
