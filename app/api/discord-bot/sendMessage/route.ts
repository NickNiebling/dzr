// app/api/discord-bot/sendMessage/route.ts
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { postDiscordChannelMessage } from '@/app/lib/discordChannelMessage'
import { isAdminNow } from '@/app/lib/discordMemberRoles'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The ZRL channel the team and rider forms post to. Members may post only here. */
const MEMBER_CHANNEL_IDS = new Set(['1297934562558611526'])

type SendMessageBody = {
  channelId?: string
  messageContent?: string
  userIds?: string[]
  roleIds?: string[]
  mentionEveryone?: boolean
}

export async function POST(request: Request) {
  const token = await getToken({ req: request as any, secret: process.env.NEXTAUTH_SECRET })
  if (!token) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  const isAdmin = await isAdminNow(token)
  const senderId = String((token as any).discordId || token.sub || '')

  const body = (await request.json().catch(() => ({}))) as SendMessageBody
  const channelId = String(body.channelId || '')
  const messageContent = String(body.messageContent || '')
  if (!channelId || !messageContent) {
    return NextResponse.json(
      { success: false, error: 'Channel ID and message content are required.' },
      { status: 400 }
    )
  }

  if (!isAdmin && !MEMBER_CHANNEL_IDS.has(channelId)) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 })
  }

  // Members may mention single users. Role pings are for admins only.
  const result = await postDiscordChannelMessage({
    channelId,
    content: messageContent,
    userIds: Array.isArray(body.userIds) ? body.userIds.slice(0, isAdmin ? 100 : 5) : [],
    roleIds: isAdmin ? body.roleIds : [],
    mentionEveryone: Boolean(body.mentionEveryone),
  })

  // Keep a trail of who posted, without the message itself.
  console.log('sendMessage', { senderId, channelId, admin: isAdmin, ok: result.ok })

  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: result.status })
  }
  return NextResponse.json({ success: true, message: result.message })
}
