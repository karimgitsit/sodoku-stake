/**
 * Referral Stats API
 * 
 * GET /api/referral/stats
 * 
 * Returns referral statistics for the signed-in user including:
 * - Total referrals
 * - Total earnings from referrals
 * - Unpaid earnings
 * - Recent earnings history
 */

import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, notSignedInResponse } from '@/lib/auth';
import { getReferralStats } from '@/lib/db';

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser(request);
    if (!user) return notSignedInResponse();

    // Get referral stats
    const stats = await getReferralStats(user.id);

    return NextResponse.json({
      referralCode: user.referral_code,
      totalReferrals: stats.totalReferrals,
      totalEarnings: stats.totalEarnings,
      unpaidEarnings: stats.unpaidEarnings,
      recentEarnings: stats.recentEarnings.map(e => ({
        id: e.id,
        sourceType: e.source_type,
        amount: e.amount,
        commissionRate: e.commission_rate,
        date: e.source_date,
        paidOut: e.paid_out,
      })),
    });

  } catch (error) {
    console.error('[API] Error fetching referral stats:', error);
    return NextResponse.json(
      { error: 'Failed to fetch referral stats' },
      { status: 500 }
    );
  }
}


