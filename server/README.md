# jodi

Designed in Covise. `system.yaml` is the source of truth: open it in VS Code to
see and edit the architecture, then run **Covise: Generate**.

## Run

```sh
docker compose up -d --build --wait
```

Then open http://localhost:8095.

## Layout

| Path | Owner |
| --- | --- |
| `services/<name>/gen/`, `docker-compose.yml`, `infra/` | Generated. Rewritten on every generate. |
| `services/<name>/app/`, `requirements.txt`, `migrations/versions/` | Yours. Created once, never overwritten. |
| Web apps: `services/<name>/app/`, `api/`, `package.json`, `next.config.ts` | Yours. Created once, never overwritten. |

## Blocks

- **gateway**: Nginx gateway (nginx 1.29)
- **api**: FastAPI service (Python · FastAPI · Uvicorn)
- **db**: PostgreSQL (PostgreSQL)
- **ink**: Cassandra (Apache Cassandra 5.0)
- **shapes**: Qdrant (Qdrant 1.21)
- **cards**: MongoDB (MongoDB 8.0)
- **search**: Elasticsearch (Elasticsearch 9.6)
- **cache**: Redis (Redis 7.4)
- **mq**: RabbitMQ (RabbitMQ 4.1)
- **shaper**: Background worker (Python · asyncio)
