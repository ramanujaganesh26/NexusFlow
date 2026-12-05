output "alb_dns_name" {
  value = aws_lb.api.dns_name
}

output "cloudfront_domain" {
  value = aws_cloudfront_distribution.web.domain_name
}

output "ecr_repository_url" {
  value = aws_ecr_repository.api.repository_url
}

output "rds_endpoint" {
  value = aws_db_instance.postgres.endpoint
}

output "redis_endpoint" {
  value = aws_elasticache_cluster.redis.cache_nodes[0].address
}
