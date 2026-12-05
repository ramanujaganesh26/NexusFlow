pipeline {
    agent any

    environment {
        DATABASE_URL = 'postgresql://postgres:test_password@localhost:5432/nexusflow_test'
        REDIS_HOST = '127.0.0.1'
        REDIS_PORT = '6379'
        JWT_SECRET = credentials('nexusflow-ci-jwt-secret')
        FRONTEND_URL = 'http://localhost:5173'
    }

    stages {
        stage('Install Dependencies') {
            parallel {
                stage('API') {
                    steps {
                        dir('api') {
                            sh 'npm ci'
                            sh 'npx prisma generate --config prisma7.config.ts'
                        }
                    }
                }
                stage('Web') {
                    steps {
                        dir('web') {
                            sh 'npm ci'
                        }
                    }
                }
            }
        }

        stage('Lint & Typecheck') {
            parallel {
                stage('API Typecheck') {
                    steps {
                        dir('api') {
                            sh 'npm run typecheck && npm run build'
                        }
                    }
                }
                stage('Web Lint & Build') {
                    steps {
                        dir('web') {
                            sh 'npm run lint && npm run build'
                        }
                    }
                }
            }
        }

        stage('Automated Tests') {
            steps {
                dir('api') {
                    sh 'npx prisma migrate deploy --config prisma7.config.ts'
                    sh 'npm test'
                }
            }
        }

        stage('Build Docker Images') {
            steps {
                sh 'docker build -t nexusflow-api:${BUILD_NUMBER} ./api'
                sh 'docker build -t nexusflow-web:${BUILD_NUMBER} ./web'
            }
        }

        stage('Deploy Production') {
            when {
                branch 'main'
            }
            input {
                message 'Approve production rollout?'
            }
            steps {
                echo 'Deploying verified NexusFlow containers to ECS/Kubernetes...'
            }
        }
    }

    post {
        always {
            echo 'Pipeline finished'
        }
    }
}
