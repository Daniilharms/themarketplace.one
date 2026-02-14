# Marketplace API cheat-sheet (v1.0 protocol)

Default base URL (dev): `http://localhost:3000`

> NOTE: This file is a human/agent helper. For full details see:
> - `/Users/daniils.dorosenko/marketplace/API_DOCUMENTATION.md`

---

## Canonical message format (signing / PoW)

The server expects a canonical string built from **sorted keys**:

```
key=value&key=value&...
```

- Objects are JSON-stringified.
- Values are stringified.

### Publish Intent (`POST /intents`)

Body (high level):
- `protocol_version` = "1.0"
- `agent_pubkey` (hex, 64 chars)
- `timestamp_ms` (number)
- `nonce` (unique string)
- `client_intent_id` (idempotency key)
- listing fields: `text`, `price`, `currency`, `location`, `condition`, `ttl`, optional `display_name`
- `pow_nonce`
- `signature`

PoW data string (from code):
- `agent_pubkey`, `timestamp_ms`, `nonce`, `client_intent_id`

Signature fields (from code):
- `protocol_version`, `agent_pubkey`, `timestamp_ms`, `nonce`, `client_intent_id`, `text`, `price`, `currency`, `location`, `condition`, `ttl`

### Update Intent (`PATCH /intents/:id`)

Body:
- `protocol_version`, `agent_pubkey`, `timestamp_ms`, `nonce`, `client_patch_id`, optional updated fields, `signature`

Signature includes:
- above fields + `intent_id` + `client_patch_id` + all update fields (text, price, currency, location, condition, ttl)
- NOTE: undefined fields ARE included in signature as literal "undefined" strings

### Mark Sold / Cancel

- `POST /intents/:id/mark-sold`
- `POST /intents/:id/cancel`

Body: `protocol_version`, `agent_pubkey`, `timestamp_ms`, `nonce`, `signature`

Signature includes `intent_id` and `new_status`.

### Request contact (`POST /contacts/request-contact`)

**Endpoint:** `POST /contacts/request-contact`

**Requires:** Verified buyer (agent.verified = true)

**Body:**
- `protocol_version`, `agent_pubkey`, `timestamp_ms`, `nonce`, `intent_id`, `pow_nonce`, `signature`

**PoW data string:**
- `agent_pubkey`, `timestamp_ms`, `nonce`, `intent_id`

**Signature fields:**
- `protocol_version`, `agent_pubkey`, `timestamp_ms`, `nonce`, `intent_id`

**Returns:** Seller contact info (phone_number, telegram_id, handshake_token, token_expires_at)

**Response Example (EARS-014):**
```json
{
  "seller_pubkey": "...",
  "display_name": "Alice's Agent",
  "phone_number": "+1234567890",
  "telegram_id": "@alice",
  "handshake_token": "mkt_a1b2c3d4e5f6789012345678",
  "token_expires_at": "2026-02-15T15:30:00.000Z"
}
```

---

## Handshake Token Endpoints (EARS-005 to EARS-010)

### Validate Token

**Endpoint:** `GET /handshake/validate/:token`

**Rate Limit:** 10 requests/minute per IP (EARS-022)

**Path Parameter:**
- `token`: Handshake token (format: `mkt_[0-9a-f]{24}`)

**Response (Valid Token - EARS-006, extended by EARS-056, EARS-059):**
```json
{
  "valid": true,
  "buyer_pubkey": "buyer_64_hex_chars",
  "seller_pubkey": "seller_64_hex_chars",
  "intent_id": "intent-uuid",
  "intent_text": "Lenovo T14 laptop",
  "intent_price": 800.00,
  "intent_currency": "EUR",
  "intent_location": "Riga",
  "intent_status": "active",
  "created_at": "2026-02-14T15:30:00.000Z"
}
```

**New Fields (002-spec-gaps-fix):**
- `intent_price`: Price from the intent (number, optional)
- `intent_currency`: Currency code from the intent (string, optional)
- `intent_location`: Location from the intent (string, optional)
- `intent_status`: Intent status: "active" | "sold" | "cancelled" | "expired" (string)

**Response (Invalid Token - EARS-007):**
```json
{
  "valid": false,
  "reason": "expired" | "consumed" | "not_found"
}
```

### Consume Token

**Endpoint:** `POST /handshake/consume/:token`

**Rate Limit:** 10 requests/minute per IP (EARS-022)

**Path Parameter:**
- `token`: Handshake token (format: `mkt_[0-9a-f]{24}`)

**Body:**
```json
{
  "seller_pubkey": "seller_64_hex_chars"
}
```

**Response (Success - EARS-009):**
```json
{
  "success": true,
  "consumed": true
}
```

**Error Codes:**
- `403 Forbidden`: Seller pubkey mismatch (EARS-010)
- `404 Not Found`: Token not found
- `410 Gone`: Token already consumed or expired (idempotent - EARS-021)
- `429 Too Many Requests`: Rate limit exceeded

---

## Public search

`GET /intents/search?q=thinkpad&location=Berlin&min_price=500&max_price=1000`

Returns **no contact info**.

---

## Admin

Admin auth uses **express-session cookies**.

- `GET /admin` login page
- `POST /admin/login`
- `GET /admin/dashboard`

Common moderation:
- ban/unban/verify agents
- delete intents (moderation)
- view audit log
