import { NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { isAdminNow } from '@/app/lib/discordMemberRoles';
import { adminDb } from '@/app/utils/firebaseAdminConfig';
import { HOLDKAPTAJN_ROLE_ID } from '@/app/lib/sharedConstants';

export async function POST(request: Request) {
  try {
    const token = await getToken({ req: request as any, secret: process.env.NEXTAUTH_SECRET });
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const requesterDiscordId = String((token as any)?.discordId || '');
    const roles = (token as any)?.roles as string[] | undefined;
    const isAdmin = await isAdminNow(token);
    if (!isAdmin && (!Array.isArray(roles) || !roles.includes(HOLDKAPTAJN_ROLE_ID))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { roleId, discordId, reason } = await request.json();
    if (!roleId || !discordId) {
      return NextResponse.json({ error: 'Missing roleId or discordId' }, { status: 400 });
    }

    // Captains can only manage their own team; Discord admins can manage any team
    const explicitDoc = await adminDb.collection('selfRoles').doc('1195850595014299669').get();
    let selfRolesDoc: any | null = null;
    if (explicitDoc.exists) {
      selfRolesDoc = explicitDoc.data();
    } else {
      const selfRolesSnap = await adminDb.collection('selfRoles').limit(1).get();
      if (!selfRolesSnap.empty) selfRolesDoc = selfRolesSnap.docs[0].data();
    }
    if (!selfRolesDoc) return NextResponse.json({ error: 'Role configuration not found' }, { status: 500 });

    const panels = selfRolesDoc?.panels || {};
    let isCaptain = false;
    for (const panel of Object.values<any>(panels)) {
      const rolesArr: any[] = Array.isArray(panel?.roles) ? panel.roles : Object.values(panel?.roles || {});
      if (Array.isArray(rolesArr)) {
        const match = rolesArr.find(r => String(r?.roleId ?? r?.id) === String(roleId));
        if (match && String(match.teamCaptainId || '') === requesterDiscordId) {
          isCaptain = true;
          break;
        }
      }
    }
    if (!isAdmin && !isCaptain) {
      return NextResponse.json({ error: 'Only the team captain or a Discord admin can remove members.' }, { status: 403 });
    }

    // Call Discord API to remove the role from the user
    const guildId = process.env.DISCORD_GUILD_ID as string;
    const botToken = process.env.DISCORD_BOT_TOKEN as string;
    if (!guildId || !botToken) {
      return NextResponse.json({ error: 'Missing Discord env (DISCORD_GUILD_ID or DISCORD_BOT_TOKEN)' }, { status: 500 });
    }

    const removeUrl = `https://discord.com/api/v10/guilds/${guildId}/members/${encodeURIComponent(discordId)}/roles/${encodeURIComponent(roleId)}`;
    const resp = await fetch(removeUrl, { method: 'DELETE', headers: { Authorization: `Bot ${botToken}` } });
    if (!resp.ok) {
      const text = await resp.text();
      return NextResponse.json({ error: `Discord API error (${resp.status}): ${text}` }, { status: 502 });
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to remove member' }, { status: 500 });
  }
}


