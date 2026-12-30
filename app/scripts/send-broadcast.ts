/**
 * Send a one-off product update / broadcast notification via World App's API.
 *
 * Defaults to the redesign announcement copy and runs in --dry-run mode unless
 * --test-wallet or --send is explicitly passed.
 *
 * Usage (from app/):
 *   npx tsx scripts/send-broadcast.ts                                  # Dry run (counts recipients & previews payload)
 *   npx tsx scripts/send-broadcast.ts --test-wallet 0xYourWallet       # Send to a single test wallet first
 *   npx tsx scripts/send-broadcast.ts --send                           # Send to all eligible users with wallets
 *   npx tsx scripts/send-broadcast.ts --send --limit 40                # Cap batch (useful for unverified 40/4h limit)
 *   npx tsx scripts/send-broadcast.ts --export-wallets wallets.txt     # Export eligible wallets for Developer Portal
 *   npx tsx scripts/send-broadcast.ts --title "..." --message "..." --path "/" --send
 *
 * Required env vars (in .env.local or shell):
 *   NEXT_PUBLIC_APP_ID
 *   WORLD_API_KEY or DEV_PORTAL_API_KEY
 *   NEXT_PUBLIC_SUPABASE_URL           (not required for --test-wallet)
 *   SUPABASE_SERVICE_ROLE_KEY          (not required for --test-wallet)
 */

import * as dotenv from 'dotenv';
import { writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import {
  buildMiniAppPath,
  MAX_NOTIFICATION_MESSAGE_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
  sendBatchToWorldApp,
  truncateNotificationText,
} from '../src/lib/notifications';

const CURRENT_FILE =
  typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);
const CURRENT_DIR =
  typeof __dirname !== 'undefined' ? __dirname : dirname(CURRENT_FILE);

export const DEFAULT_BROADCAST_TITLE = '🧩 Redesigned! Play to win';
export const DEFAULT_BROADCAST_MESSAGE =
  "Sodoku Stake has been redesigned and improved with a cleaner board and bigger keys. Solve today's puzzle before midnight UTC to win a share of today's USDC prize pool!";
export const DEFAULT_BROADCAST_PATH = '/';

interface CliOptions {
  send: boolean;
  testWallet?: string;
  exportWallets?: string;
  title: string;
  message: string;
  path: string;
  limit?: number;
}

interface EligibleUser {
  id: string;
  username: string | null;
  wallet_address: string;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    send: false,
    title: DEFAULT_BROADCAST_TITLE,
    message: DEFAULT_BROADCAST_MESSAGE,
    path: DEFAULT_BROADCAST_PATH,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--send') {
      options.send = true;
    } else if (arg === '--dry-run') {
      options.send = false;
    } else if (arg === '--test-wallet' && argv[i + 1]) {
      options.testWallet = argv[++i];
    } else if (arg === '--export-wallets' && argv[i + 1]) {
      options.exportWallets = argv[++i];
    } else if (arg === '--title' && argv[i + 1]) {
      options.title = argv[++i];
    } else if (arg === '--message' && argv[i + 1]) {
      options.message = argv[++i];
    } else if (arg === '--path' && argv[i + 1]) {
      options.path = argv[++i];
    } else if (arg === '--limit' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        options.limit = parsed;
      }
    }
  }

  return options;
}

async function fetchEligibleUsers(): Promise<EligibleUser[]> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const pageSize = 1000;
  const users: EligibleUser[] = [];
  const seenWallets = new Set<string>();

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('users')
      .select('id, username, wallet_address, notifications_enabled')
      .not('wallet_address', 'is', null)
      .neq('notifications_enabled', false)
      .order('updated_at', { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`Failed to fetch eligible users: ${error.message}`);
    }

    if (!data || data.length === 0) break;

    for (const row of data) {
      const wallet = typeof row.wallet_address === 'string' ? row.wallet_address.trim() : '';
      if (!wallet) continue;
      const key = wallet.toLowerCase();
      if (seenWallets.has(key)) continue;
      seenWallets.add(key);
      users.push({
        id: row.id as string,
        username: (row.username as string | null) ?? null,
        wallet_address: wallet,
      });
    }

    if (data.length < pageSize) break;
  }

  return users;
}

async function main() {
  dotenv.config({ path: resolve(CURRENT_DIR, '../.env.local') });
  const options = parseArgs(process.argv.slice(2));
  const appId = (process.env.NEXT_PUBLIC_APP_ID || '').trim();
  const apiKey = (process.env.WORLD_API_KEY || process.env.DEV_PORTAL_API_KEY || '').trim();

  const safeTitle = truncateNotificationText(options.title, MAX_NOTIFICATION_TITLE_LENGTH);
  const safeMessage = truncateNotificationText(options.message, MAX_NOTIFICATION_MESSAGE_LENGTH);
  const miniAppPath = appId ? buildMiniAppPath(appId, options.path) : '(NEXT_PUBLIC_APP_ID not set)';

  console.log('\n📣 SODOKU STAKE NOTIFICATION BROADCAST\n');
  console.log('='.repeat(70));
  console.log(`Title   (${safeTitle.length}/${MAX_NOTIFICATION_TITLE_LENGTH}): ${safeTitle}`);
  console.log(`Message (${safeMessage.length}/${MAX_NOTIFICATION_MESSAGE_LENGTH}): ${safeMessage}`);
  console.log(`Link:    ${miniAppPath}`);
  console.log('='.repeat(70));

  if (options.title !== safeTitle) {
    console.warn(`⚠️  Title exceeded ${MAX_NOTIFICATION_TITLE_LENGTH} chars and was truncated.`);
  }
  if (options.message !== safeMessage) {
    console.warn(`⚠️  Message exceeded ${MAX_NOTIFICATION_MESSAGE_LENGTH} chars and was truncated.`);
  }

  // Single-wallet smoke test mode
  if (options.testWallet) {
    if (!appId || !apiKey) {
      throw new Error('Missing NEXT_PUBLIC_APP_ID or WORLD_API_KEY / DEV_PORTAL_API_KEY');
    }

    console.log(`\n🧪 Sending TEST notification to ${options.testWallet}...`);
    const result = await sendBatchToWorldApp([options.testWallet], safeTitle, safeMessage, options.path);

    if (result.error) {
      console.error(`❌ API request failed: ${result.error}`);
      process.exit(1);
    }

    const item = result.results[0];
    if (item?.sent) {
      console.log('✅ Test notification delivered to World App! Check your phone.');
    } else {
      console.log(`⚠️  API returned ${result.status}, but wallet was NOT delivered: ${item?.reason || 'unknown reason'}`);
      process.exit(1);
    }
    return;
  }

  const allEligible = await fetchEligibleUsers();
  const recipients = options.limit ? allEligible.slice(0, options.limit) : allEligible;

  console.log(`\n👥 Eligible users with wallets (not opted out): ${allEligible.length}`);
  if (options.limit && options.limit < allEligible.length) {
    console.log(`   Capped to first ${recipients.length} users via --limit ${options.limit}`);
  }

  if (options.exportWallets) {
    const outputPath = resolve(process.cwd(), options.exportWallets);
    writeFileSync(outputPath, recipients.map((u) => u.wallet_address).join('\n') + '\n', 'utf8');
    console.log(`📄 Exported ${recipients.length} wallet addresses to ${outputPath}`);
    if (!options.send) return;
  }

  if (!options.send) {
    console.log('\n🔍 DRY RUN — nothing was sent.');
    console.log('   1. Test on your own phone first:');
    console.log('      npx tsx scripts/send-broadcast.ts --test-wallet 0xYOUR_WALLET');
    console.log('   2. Send to everyone once verified:');
    console.log('      npx tsx scripts/send-broadcast.ts --send\n');
    return;
  }

  if (!appId || !apiKey) {
    throw new Error('Missing NEXT_PUBLIC_APP_ID or WORLD_API_KEY / DEV_PORTAL_API_KEY');
  }

  if (recipients.length === 0) {
    console.log('\n⚠️  No eligible recipients found.');
    return;
  }

  console.log(`\n🚀 Sending to ${recipients.length} wallets...`);
  const batchResult = await sendBatchToWorldApp(
    recipients.map((u) => u.wallet_address),
    safeTitle,
    safeMessage,
    options.path
  );

  // Log outcomes to notifications table
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const userByWallet = new Map<string, EligibleUser>();
  for (const user of recipients) {
    userByWallet.set(user.wallet_address.toLowerCase(), user);
  }

  const nowIso = new Date().toISOString();
  const rowsToInsert = batchResult.results
    .map((item) => {
      const user = userByWallet.get(item.walletAddress.toLowerCase());
      if (!user) return null;
      return {
        user_id: user.id,
        notification_type: 'announcement',
        notification_subtype: 'product_update',
        title: safeTitle,
        body: safeMessage,
        deep_link: batchResult.miniAppPath || null,
        variant: 'A',
        status: item.sent ? 'sent' : 'failed',
        sent_at: item.sent ? nowIso : null,
        world_notification_id: item.sent ? 'sent' : null,
        error_message: item.sent ? null : (item.reason || 'Not delivered'),
        trigger_data: { broadcast: true },
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  for (let i = 0; i < rowsToInsert.length; i += 500) {
    const { error: logError } = await supabase.from('notifications').insert(rowsToInsert.slice(i, i + 500));
    if (logError) {
      console.warn(`⚠️  Failed to log batch ${i}-${i + 500} to notifications table: ${logError.message}`);
    }
  }

  const delivered = batchResult.results.filter((r) => r.sent).length;
  const failed = batchResult.results.length - delivered;
  const reasons = new Map<string, number>();
  for (const r of batchResult.results) {
    if (!r.sent) {
      const key = r.reason || 'unknown';
      reasons.set(key, (reasons.get(key) || 0) + 1);
    }
  }

  console.log('\n📊 BROADCAST SUMMARY');
  console.log(`   ✅ Delivered: ${delivered}`);
  console.log(`   ❌ Not delivered: ${failed}`);
  if (reasons.size > 0) {
    console.log('   Breakdown of undelivered:');
    for (const [reason, count] of reasons.entries()) {
      console.log(`     - ${reason}: ${count}`);
    }
  }
  console.log('');
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(CURRENT_FILE);

if (isDirectExecution) {
  main().catch((error) => {
    console.error('\n❌ Broadcast error:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
