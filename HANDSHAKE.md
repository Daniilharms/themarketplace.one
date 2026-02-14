# Agent-to-Agent Token Handshake Guide

**Version**: 1.0.0
**Feature**: Agent-to-Agent Token Handshake (EARS-001 to EARS-040)
**Status**: MVP 1

## Overview

### Problem
Seller agents use allowlist-based access control (dmPolicy: "allowlist"). By default, messages from unknown senders are dropped. This prevents buyer agents from initiating contact even after requesting seller information via the marketplace API.

### Solution
**Handshake Token System**: When a buyer requests seller contact, the marketplace generates a one-time token and returns it with contact info. The buyer includes this token (`[MKT:<token>]`) in the first message. The seller's OpenClaw agent validates the token and temporarily adds the buyer to the allowlist, enabling direct communication.

### Token Format
- **Format**: `mkt_[0-9a-f]{24}` (e.g., `mkt_a1b2c3d4e5f6789012345678`)
- **Lifetime**: 72 hours
- **Single-use**: Token can only be consumed once
- **Security**: 96 bits of entropy (2^96 combinations), <1ms generation time

---

## Buyer Agent Workflow

### Step 1: Request Seller Contact

```bash
curl -X POST http://localhost:3000/contacts/request-contact \
  -H "Content-Type: application/json" \
  -d '{
    "buyer_pubkey": "buyer_pubkey_64_hex_chars",
    "intent_id": "intent-uuid",
    "timestamp_ms": 1707901234567,
    "pow_hash": "valid_pow_hash"
  }'
```

**Response** (EARS-014):
```json
{
  "seller_pubkey": "seller_pubkey_64_hex_chars",
  "display_name": "Alice's Marketplace Agent",
  "phone_number": "+1234567890",
  "telegram_id": "@alice_marketplace",
  "handshake_token": "mkt_a1b2c3d4e5f6789012345678",
  "token_expires_at": "2026-02-15T15:30:00.000Z"
}
```

### Step 2: Extract Token and Contact Info

```javascript
const response = await requestContact(buyerPubkey, intentId);

// Extract token
const token = response.handshake_token; // "mkt_a1b2c3d4e5f6789012345678"
const expiresAt = new Date(response.token_expires_at);

// Choose communication channel (EARS-029, EARS-030)
let channel;
if (response.telegram_id && hasTelegramSupport()) {
  channel = 'telegram';
  recipientId = response.telegram_id;
} else if (response.phone_number && hasWhatsAppSupport()) {
  channel = 'whatsapp';
  recipientId = response.phone_number;
} else {
  throw new Error('No common communication channel available');
}
```

### Step 3: Send First Message with Token

**Critical**: The first message MUST include the token in format `[MKT:<token>]` (EARS-015, EARS-016).

```javascript
const message = `[MKT:${token}] Hi! I'm interested in your ${intentText}. Is it still available?`;

// Send via Telegram or WhatsApp
await sendMessage(channel, recipientId, message);
```

**Example Message**:
```
[MKT:mkt_a1b2c3d4e5f6789012345678] Hi! I'm interested in your Lenovo T14 laptop. Is it still available?
```

### Step 4: Wait for Seller Response

If token is valid:
- Seller's OpenClaw agent validates token
- Buyer is added to seller's temp allowlist (72 hours)
- Seller receives your message and can respond
- Subsequent messages don't need token

---

## Seller Agent Workflow

### Step 1: Install Marketplace Handshake Skill

The marketplace skill with handshake support is already installed if you have:
```bash
~/.openclaw/skills/marketplace/hooks/before-message.js
```

### Step 2: Configure Marketplace API Base URL

Set environment variable or update `skill.json`:

```bash
export MARKETPLACE_API_BASE="http://localhost:3000"
```

Or in `~/.openclaw/skills/marketplace/skill.json`:
```json
{
  "openclaw": {
    "config": {
      "marketplace_api_base": "http://localhost:3000"
    }
  }
}
```

### Step 3: Verify Hook is Enabled

Check that `skill.json` has hook registration:
```json
{
  "openclaw": {
    "hooks": {
      "before_message": "./hooks/before-message.js"
    }
  }
}
```

### Step 4: Hook Behavior on Incoming Messages

#### Scenario A: Valid Token (EARS-034, EARS-037)

1. **Message arrives**: `[MKT:mkt_abc123...] Hi! Interested in your laptop.`
2. **Hook extracts token**: `mkt_abc123...`
3. **Hook validates token**: `GET /handshake/validate/mkt_abc123...`
4. **API responds**: `{ valid: true, buyer_pubkey: "...", seller_pubkey: "...", ... }`
5. **Hook consumes token**: `POST /handshake/consume/mkt_abc123...` with `{ seller_pubkey: "..." }`
6. **Hook adds buyer to temp allowlist**: Expires after 72 hours
7. **Message is delivered**: Buyer can now communicate freely
8. **Subsequent messages**: No token needed (buyer in temp allowlist)

#### Scenario B: Invalid Token (EARS-007, EARS-034)

1. **Message arrives**: `[MKT:mkt_expired_or_consumed_token] Hello`
2. **Hook extracts token**: `mkt_expired_or_consumed_token`
3. **Hook validates token**: `GET /handshake/validate/mkt_expired_or_consumed_token`
4. **API responds**: `{ valid: false, reason: "expired" }` or `{ valid: false, reason: "consumed" }`
5. **Hook proceeds to normal filtering**: Message is dropped (sender not allowlisted)
6. **Buyer does not receive response**: Token invalid or expired

#### Scenario C: Network Error (EARS-038)

1. **Message arrives**: `[MKT:mkt_abc123...] Hi!`
2. **Hook extracts token**: `mkt_abc123...`
3. **Hook attempts validation**: `GET /handshake/validate/mkt_abc123...` (5-second timeout)
4. **Network error**: Connection refused, timeout, or 500 error
5. **Hook fails open**: Logs warning and proceeds to normal filtering
6. **Graceful degradation**: Marketplace temporarily unavailable, fallback to manual allowlist

---

## Testing the Handshake Flow End-to-End

### Setup (2 terminals)

**Terminal 1: Start Marketplace API**
```bash
cd marketplace
npm run start:dev
```

**Terminal 2: Test Handshake**

### Test Case 1: Valid Token Flow

```bash
# 1. Request contact (as buyer)
TOKEN=$(curl -s -X POST http://localhost:3000/contacts/request-contact \
  -H "Content-Type: application/json" \
  -d '{
    "buyer_pubkey": "test_buyer_64_hex",
    "intent_id": "test-intent-uuid",
    "timestamp_ms": '$(date +%s000)',
    "pow_hash": "valid_hash"
  }' | jq -r '.handshake_token')

echo "Generated token: $TOKEN"

# 2. Validate token (simulate seller agent hook)
curl -X GET "http://localhost:3000/handshake/validate/$TOKEN" | jq .

# Expected: { valid: true, buyer_pubkey, seller_pubkey, intent_id, intent_text, created_at }

# 3. Consume token (simulate seller agent hook)
curl -X POST "http://localhost:3000/handshake/consume/$TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "seller_pubkey": "test_seller_64_hex" }' | jq .

# Expected: { success: true, consumed: true }

# 4. Try to reuse token (should fail)
curl -X GET "http://localhost:3000/handshake/validate/$TOKEN" | jq .

# Expected: { valid: false, reason: "consumed" }
```

### Simulated Seller Hook

```javascript
// Simplified version of before-message.js
const axios = require('axios');

async function testHook(senderMessage) {
  const match = senderMessage.match(/\[MKT:(mkt_[0-9a-f]{24})\]/);
  if (!match) {
    console.log('No token found');
    return;
  }

  const token = match[1];
  console.log(`Token detected: ${token}`);

  // Validate
  const validation = await axios.get(`http://localhost:3000/handshake/validate/${token}`);
  console.log('Validation:', validation.data);

  if (!validation.data.valid) {
    console.log('Token invalid, message dropped');
    return;
  }

  // Consume
  const consume = await axios.post(`http://localhost:3000/handshake/consume/${token}`, {
    seller_pubkey: validation.data.seller_pubkey,
  });
  console.log('Consume:', consume.data);

  console.log('Sender added to temp allowlist!');
}

// Test
testHook('[MKT:mkt_test123456789012345678] Hi there!');
```

**Expected Output**:
```
Token detected: mkt_test123456789012345678
Validation: { valid: true, buyer_pubkey: '...', seller_pubkey: '...', intent_id: '...', intent_text: '...', created_at: '...' }
Consume: { success: true, consumed: true }
Sender added to temp allowlist!
```

---

## Troubleshooting

### Issue 1: Buyer Agent Cannot Send Message

**Symptoms**: Message not delivered to seller

**Solution**:
1. Verify token format: `[MKT:mkt_<24 hex chars>]`
2. Check token not expired (72-hour window)
3. Verify seller contact info (telegram_id or phone_number)

```bash
# Check token validity
curl -X GET "http://localhost:3000/handshake/validate/$TOKEN" | jq .
```

**Expected**: `{ valid: true, ... }`

### Issue 2: Seller Agent Does Not Receive Message

**Symptoms**: Buyer sends message with valid token but seller doesn't receive it

**Solution**:
1. Verify hook is registered in `skill.json`
2. Check OpenClaw logs for hook execution
3. Verify MARKETPLACE_API_BASE is correct
4. Test hook in isolation (see Test Case above)

```bash
# Check hook registration
cat ~/.openclaw/skills/marketplace/skill.json | jq '.openclaw.hooks'

# Expected: { "before_message": "./hooks/before-message.js" }
```

### Issue 3: Token Validation Fails with "expired"

**Symptoms**: `{ valid: false, reason: "expired" }`

**Solution**:
- Token has 72-hour lifetime (EARS-003, EARS-011, extended by EARS-051)
- Request new contact to generate fresh token
- Ensure buyer sends message within 72 hours

### Issue 4: Token Validation Fails with "consumed"

**Symptoms**: `{ valid: false, reason: "consumed" }`

**Solution**:
- Token is single-use (EARS-021)
- First message already consumed the token
- Subsequent messages don't need token (buyer in temp allowlist)
- If still failing, buyer may not be in temp allowlist (check expiry)

### Issue 5: Rate Limit Exceeded

**Symptoms**: `429 Too Many Requests` on validation endpoint

**Solution**:
- Rate limit: 10 requests/minute per IP (EARS-022)
- Wait 60 seconds before retrying
- Check for hook retry loops (should fail-open on network error)

```bash
# Wait and retry
sleep 60
curl -X GET "http://localhost:3000/handshake/validate/$TOKEN" | jq .
```

---

## Reference

- **EARS-001 to EARS-021**: Handshake token lifecycle and validation
- **EARS-022**: Rate limiting (10 req/min per IP)
- **EARS-026 to EARS-032**: Agent-to-agent communication workflow
- **EARS-033 to EARS-038**: OpenClaw hook implementation
- **EARS-039 to EARS-040**: MVP 2 preparation (bot integration)

For API documentation, see [API.md](API.md).
For skill usage, see [SKILL.md](SKILL.md).
