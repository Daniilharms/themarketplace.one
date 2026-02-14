/**
 * OpenClaw Before Message Hook
 *
 * Intercepts messages from unknown senders BEFORE allowlist filtering
 * to detect and validate marketplace handshake tokens.
 *
 * EARS-033, EARS-034, EARS-035, EARS-036, EARS-037, EARS-038
 * Extended in 002-spec-gaps-fix:
 * - EARS-046 to EARS-050: Allowlist persistence
 * - EARS-054, EARS-055: Enhanced seller notification + strip MKT prefix
 * - EARS-057, EARS-058: Race condition fix (allowlist before consume)
 * - EARS-060: Intent status warning
 *
 * Hook behavior:
 * 1. Extract token from message pattern: [MKT:<token>]
 * 2. Validate token via Marketplace API
 * 3. If valid: add sender to temp allowlist FIRST (race fix)
 * 4. Persist allowlist to file
 * 5. Consume token (async, non-blocking)
 * 6. Strip [MKT:] prefix from message
 * 7. Notify seller with enhanced context
 * 8. On network error: fail-open (proceed to normal filtering)
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');

// In-memory temp allowlist (session-scoped, persisted to file)
// Map<sender_id, { expiry: Date, buyer_pubkey: string, seller_pubkey: string, intent_id: string }>
const tempAllowlist = new Map();

// Token extraction regex: [MKT:<token>] where token is mkt_[0-9a-f]{24}
const TOKEN_REGEX = /\[MKT:(mkt_[0-9a-f]{24})\]/;

// API configuration (from skill.json or env var)
const MARKETPLACE_API_BASE = process.env.MARKETPLACE_API_BASE || 'http://localhost:3000';
const VALIDATION_TIMEOUT = 5000; // 5 seconds (EARS-038)

// Allowlist persistence file (EARS-046)
const SKILL_DIR = path.join(process.env.HOME || process.env.USERPROFILE, '.openclaw', 'skills', 'marketplace');
const DATA_DIR = path.join(SKILL_DIR, 'data');
const ALLOWLIST_FILE = path.join(DATA_DIR, 'temp-allowlist.json');

/**
 * Load allowlist from file on startup (EARS-047)
 */
function loadAllowlist() {
  try {
    if (!fs.existsSync(ALLOWLIST_FILE)) {
      console.log('[Handshake Hook] No allowlist file found, starting with empty allowlist');
      return;
    }

    const fileContent = fs.readFileSync(ALLOWLIST_FILE, 'utf-8');
    const data = JSON.parse(fileContent);

    if (!data.entries || !Array.isArray(data.entries)) {
      console.warn('[Handshake Hook] Invalid allowlist file format, starting with empty allowlist');
      return;
    }

    const now = new Date();
    let loadedCount = 0;
    let expiredCount = 0;

    // Restore non-expired entries (EARS-048)
    for (const entry of data.entries) {
      const expiry = new Date(entry.expires_at);

      if (expiry > now) {
        tempAllowlist.set(entry.sender_id, {
          expiry,
          buyer_pubkey: entry.buyer_pubkey,
          seller_pubkey: entry.seller_pubkey,
          intent_id: entry.intent_id,
          added_at: new Date(entry.added_at),
        });
        loadedCount++;
      } else {
        expiredCount++;
      }
    }

    console.log(`[Handshake Hook] Restored ${loadedCount} allowlist entries from file (${expiredCount} expired entries discarded)`);

    // Update file to remove expired entries (EARS-048)
    if (expiredCount > 0) {
      saveAllowlist();
    }
  } catch (error) {
    console.error('[Handshake Hook] Failed to load allowlist from file:', error.message);
    console.log('[Handshake Hook] Starting with empty allowlist (fail-safe)');
  }
}

/**
 * Save allowlist to file (EARS-046)
 */
function saveAllowlist() {
  try {
    // Create data directory if not exists (EARS-049)
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      console.log('[Handshake Hook] Created data directory:', DATA_DIR);
    }

    // Convert Map to JSON structure
    const entries = [];
    for (const [sender_id, data] of tempAllowlist.entries()) {
      entries.push({
        sender_id,
        buyer_pubkey: data.buyer_pubkey,
        seller_pubkey: data.seller_pubkey,
        intent_id: data.intent_id,
        added_at: data.added_at.toISOString(),
        expires_at: data.expiry.toISOString(),
      });
    }

    const fileData = {
      version: '1.0',
      entries,
    };

    // Write atomically (write to temp file, then rename)
    const tempFile = ALLOWLIST_FILE + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(fileData, null, 2), 'utf-8');
    fs.renameSync(tempFile, ALLOWLIST_FILE);

    console.log(`[Handshake Hook] Saved ${entries.length} allowlist entries to file`);
  } catch (error) {
    console.error('[Handshake Hook] Failed to save allowlist to file:', error.message);
    // Continue without persistence (fail-safe) - allowlist remains in memory
  }
}

/**
 * Before Message Hook Entry Point
 *
 * @param {Object} context - Hook context
 * @param {string} context.sender - Sender identifier (pubkey or telegram_id)
 * @param {string} context.message - Message text
 * @param {boolean} context.isAllowlisted - Whether sender is in permanent allowlist
 * @param {Function} next - Callback to proceed with message processing
 */
async function beforeMessageHook(context, next) {
  const { sender, message, isAllowlisted } = context;

  try {
    // Skip token check if sender already allowlisted (permanent or temp)
    if (isAllowlisted || tempAllowlist.has(sender)) {
      console.log(`[Handshake Hook] Sender ${sender} already in allowlist, skipping token check`);
      return next();
    }

    // Extract token from message (EARS-015, EARS-016)
    const match = message.match(TOKEN_REGEX);
    if (!match) {
      console.log(`[Handshake Hook] No token found in message from ${sender}, proceeding to normal filtering`);
      return next(); // No token, proceed to normal allowlist filtering
    }

    const token = match[1];
    console.log(`[Handshake Hook] Token detected from ${sender}: ${token}`);

    // Validate token via Marketplace API (EARS-034)
    const validationUrl = `${MARKETPLACE_API_BASE}/handshake/validate/${token}`;
    console.log(`[Handshake Hook] Validating token: GET ${validationUrl}`);

    let validationResponse;
    try {
      validationResponse = await axios.get(validationUrl, {
        timeout: VALIDATION_TIMEOUT,
      });
    } catch (error) {
      // Network error: fail-open (EARS-038)
      console.warn(`[Handshake Hook] Token validation failed (network error), failing open:`, error.message);
      return next();
    }

    const validation = validationResponse.data;

    // Check if token is valid (EARS-006, EARS-007)
    if (!validation.valid) {
      console.log(`[Handshake Hook] Token invalid (reason: ${validation.reason}), proceeding to normal filtering`);
      return next(); // Invalid token, proceed to normal allowlist filtering (message will be dropped)
    }

    console.log(`[Handshake Hook] Token valid! buyer=${validation.buyer_pubkey.substring(0, 8)}..., seller=${validation.seller_pubkey.substring(0, 8)}...`);

    // ===== RACE CONDITION FIX (EARS-057) =====
    // Add sender to temp allowlist BEFORE consuming token
    // This prevents second message from being dropped while consume is in-flight

    const expiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h (handshake session lifetime)
    const added_at = new Date();

    tempAllowlist.set(sender, {
      expiry,
      buyer_pubkey: validation.buyer_pubkey,
      seller_pubkey: validation.seller_pubkey,
      intent_id: validation.intent_id,
      added_at,
    });

    console.log(`[Handshake Hook] Sender ${sender} added to temp allowlist (expires: ${expiry.toISOString()})`);

    // Persist to file (EARS-046)
    saveAllowlist();

    // ===== CONSUME TOKEN (ASYNC, NON-BLOCKING) (EARS-058) =====
    // Consume happens AFTER allowlist add to avoid race condition
    const consumeUrl = `${MARKETPLACE_API_BASE}/handshake/consume/${token}`;
    console.log(`[Handshake Hook] Consuming token (async): POST ${consumeUrl}`);

    // Fire-and-forget: don't await (EARS-058)
    axios.post(consumeUrl, {
      seller_pubkey: validation.seller_pubkey, // Authorization: seller must match (EARS-010)
    }, {
      timeout: VALIDATION_TIMEOUT,
    })
      .then(() => {
        console.log(`[Handshake Hook] Token consumed successfully`);
      })
      .catch((error) => {
        // Log error but don't rollback allowlist (EARS-058)
        console.warn(`[Handshake Hook] Token consumption failed (buyer still allowlisted):`, error.message);
      });

    // ===== ENHANCED SELLER NOTIFICATION (EARS-054, EARS-055, EARS-060) =====
    // Strip [MKT:token] prefix from message (EARS-055)
    const cleanMessage = message.replace(TOKEN_REGEX, '').trim() || '(no message)';

    // Enhanced notification with full context (EARS-054)
    const notification = `
🛒 New buyer contact via Marketplace:

Intent: ${validation.intent_text || 'N/A'}
Price: ${validation.intent_price || 'N/A'} ${validation.intent_currency || ''} | Location: ${validation.intent_location || 'N/A'}
Intent ID: ${validation.intent_id ? validation.intent_id.substring(0, 8) : 'N/A'}
Buyer: ${validation.buyer_pubkey.substring(0, 12)}...
Channel: ${sender.startsWith('telegram:') ? 'telegram' : 'whatsapp'}

Buyer's message:
"${cleanMessage}"
${validation.intent_status && validation.intent_status !== 'active' ? `\n⚠️ Note: This intent is no longer active (status: ${validation.intent_status}).\nThe buyer may not be aware. Consider informing them.` : ''}
`.trim();

    console.log('[Handshake Hook] Seller notification:', notification);

    // Update context message to strip MKT prefix (EARS-055)
    context.message = cleanMessage;

    // Proceed with message processing (bypass allowlist filtering)
    return next();

  } catch (error) {
    // Unexpected error: fail-open (EARS-038)
    console.error(`[Handshake Hook] Unexpected error in hook, failing open:`, error);
    return next();
  }
}

// Cleanup expired entries from temp allowlist (run periodically)
setInterval(() => {
  const now = new Date();
  let cleanedCount = 0;

  for (const [sender, data] of tempAllowlist.entries()) {
    if (data.expiry < now) {
      tempAllowlist.delete(sender);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`[Handshake Hook] Cleaned ${cleanedCount} expired entries from temp allowlist`);
    saveAllowlist(); // Update file after cleanup
  }
}, 60 * 60 * 1000); // Cleanup every hour

// Load allowlist on startup (EARS-047)
loadAllowlist();

// Export hook
module.exports = beforeMessageHook;
