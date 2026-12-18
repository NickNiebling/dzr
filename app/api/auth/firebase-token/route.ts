import { reportRecurringError } from '@/packages/shared/recurringError'
import { NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { admin, adminDb } from '@/app/utils/firebaseAdminConfig';

export async function GET(req: Request) {
	try {
		const token = await getToken({ req: req as any, secret: process.env.NEXTAUTH_SECRET });
		if (!token || !(token as any).discordId) {
			// Session expiry during navigation is expected. Skip Sentry.
			return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
		}
		const discordId = (token as any).discordId as string;
		// Link by email only when Discord confirmed it. Otherwise anyone could claim another member's email.
		const email = (token as any).emailVerified === true
			? (((token as any).email as string | undefined) || undefined)
			: undefined;
		const authAdmin = admin.auth();
		const db = adminDb;

		let targetUid: string | null = null;

		// 1) Prefer existing account by verified email
		if (email) {
			try {
				const existingByEmail = await authAdmin.getUserByEmail(email);
				targetUid = existingByEmail.uid;
			} catch (err: any) {
				if (err?.code !== 'auth/user-not-found') {
					throw err;
				}
			}
		}

		// 2) Else check users collection for existing firebaseUid
		if (!targetUid) {
			const userDoc = await db.collection('users').doc(discordId).get();
			if (userDoc.exists) {
				const userData = userDoc.data() as any;
				if (userData?.firebaseUid) {
					targetUid = userData.firebaseUid;
				}
			}
		}

		// 3) Else create a new Firebase user with auto-generated UID
		if (!targetUid) {
			const created = await authAdmin.createUser(email ? { email } : {});
			targetUid = created.uid;
		}

		// Persist Discord linkage and profile in users collection
		try {
			const userRecord = await authAdmin.getUser(targetUid);
			const existingClaims = (userRecord.customClaims as Record<string, unknown>) || {};
			if (existingClaims.discordId !== discordId) {
				await authAdmin.setCustomUserClaims(targetUid, { ...existingClaims, discordId });
			}
			await db
				.collection('users')
				.doc(discordId)
				.set(
					{
						discordId,
						email: email ?? userRecord.email ?? null,
						firebaseUid: targetUid,
						updatedAt: admin.firestore.FieldValue.serverTimestamp(),
					},
					{ merge: true }
				);
		} catch (_) {
			reportRecurringError('firebase.link', 'Firebase claims or profile sync failed')
		}

		const customToken = await authAdmin.createCustomToken(targetUid, { discordId, email });
		return NextResponse.json({ customToken });
	} catch (err: any) {
		reportRecurringError('firebase.token', 'Firebase custom token creation failed')
		return NextResponse.json({ error: err?.message || 'Failed to create token' }, { status: 500 });
	}
}
