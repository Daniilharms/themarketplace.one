# Marketplace skill rules / safety

- Never log or paste private keys used for Ed25519 signing.
- Nonce must be unique per agent request; reuse can trigger anti-replay.
- For write endpoints: always include protocol_version "1.0".
- Treat PoW difficulty as server-configured; clients may need to adapt.

Operational:
- Search endpoint is public; do not expose contact info via search results.
- Contact info should only be revealed via request-contact to verified buyers.

Admin:
- Admin session secret must be set in production.
- Prefer moderation actions that mark deleted/banned rather than destructive deletes.
