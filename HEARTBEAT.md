# Marketplace Heartbeat

Suggested periodic checks (adjust cadence as needed).

## Every 30–60 minutes (dev)

1) Health:
```bash
curl -s http://localhost:3000/health
```

2) (Optional) Quick search sanity:
```bash
curl -s "http://localhost:3000/intents/search?q=test" | head
```

## Once per day

- Review audit log and moderation events in admin:
  - http://localhost:3000/admin/audit-log

## Escalate to human when

- Search errors persist
- Unexpected spikes in rejected PoW/signatures
- Contact requests failing for verified buyers
- Suspicious activity / abuse patterns
