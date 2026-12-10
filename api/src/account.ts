import { prisma } from './db.ts'

// The logged-in user as the app sees them: identity plus their public profile fields.
export interface AccountUser {
  id: string
  username: string
  displayName: string | null
  bio: string | null
  avatarUrl: string | null
}

// Public URL of a profile picture. The version changes on every upload, so browsers can cache
// each URL for a long time and still pick up a new picture straight away.
export function avatarUrl(username: string, avatar: { updatedAt: Date } | null): string | null {
  return avatar ? `/api/public/users/${encodeURIComponent(username)}/avatar?v=${avatar.updatedAt.getTime()}` : null
}

export async function accountUser(id: string): Promise<AccountUser> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id },
    select: { id: true, username: true, displayName: true, bio: true, avatar: { select: { updatedAt: true } } },
  })
  const { avatar, ...rest } = user
  return { ...rest, avatarUrl: avatarUrl(user.username, avatar) }
}
