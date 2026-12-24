// app/api/zr/[id]/route.ts

import { NextRequest, NextResponse } from 'next/server';
import { fetchRiderdata } from '@/app/utils/fetchZPdata';

/**
 * Example: GET /api/zr/15690
 * Dynamically fetch rider data for the provided "id"
 */
export async function GET(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { id } = params;

  if (!id) {
    return NextResponse.json(
      { error: 'Missing rider ID' },
      { status: 400 }
    );
  }

  const riderData = await fetchRiderdata(id);

  if (riderData === 'not-found') {
    return NextResponse.json({ error: 'Rider not found' }, { status: 404 });
  }

  if (!riderData) {
    return NextResponse.json(
      { error: 'Unable to fetch race data' },
      { status: 500 }
    );
  }

  return NextResponse.json(riderData, { status: 200 });
}
