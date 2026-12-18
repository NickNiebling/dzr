export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';
import { NextRequest, NextResponse } from 'next/server';
import { fetchClubdata, ClubData } from '@/app/utils/fetchZPdata';
import { adminDb } from '@/app/utils/firebaseAdminConfig';

const DZR_CLUB_ID = '11939';

/**
 * GET /api/zr/[club]
 * Fetches the club data and stores it in Firestore under:
 * collection: "club_stats"
 * document: {YYYY-MM-DD}
 *
 * ZRS is taken from ZwiftRacing (`zrs.score`) and copied to `racingScore`
 * so existing consumers do not need the Zwift profile queue.
 */
export async function GET(request: NextRequest, props: { params: Promise<{ club: string }> }) {
  const params = await props.params;
  // Explicitly disable any caching at the edge or intermediate proxies
  (request as any).headers?.set?.('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  const { club } = params;

  if (!club) {
    return NextResponse.json({ error: 'Missing club ID' }, { status: 400 });
  }

  // The daily snapshot is the DZR club only. Any other ID would overwrite it with another club's data.
  if (club !== DZR_CLUB_ID) {
    return NextResponse.json({ error: 'Unknown club ID' }, { status: 404 });
  }

  // Fetch club data
  const clubData: ClubData | null = await fetchClubdata(club);
  if (!clubData) {
    return NextResponse.json({ error: 'Unable to fetch club data' }, { status: 500 });
  }

  // Prepare Firestore document reference
  const dateId = new Date().toISOString().split('T')[0]; // Format: YYYY-MM-DD
  const docRef = adminDb.collection('club_stats').doc(dateId);

  // Let the data expire in 31 days
  const expiresAt = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);

  try {
    // Store the entire clubData directly under "club_stats/{YYYY-MM-DD}"
    await docRef.set({
      timestamp: new Date().toISOString(),
      clubId: club,
      data: clubData,
      expiresAt: expiresAt, 
    });

    console.log(`Data stored in Firestore: club_stats/${dateId}`);
  } catch (err) {
    console.error('Error saving data to Firestore:', err);
    return NextResponse.json({ error: 'Failed to save data' }, { status: 500 });
  }

  const res = NextResponse.json('Data saved', { status: 200 });
  res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  return res;
}
