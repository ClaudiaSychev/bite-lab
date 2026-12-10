import type { User } from '../auth/auth-context.ts'

// These match the api's limits in api/src/profile.ts.
export const MAX_DISPLAY_NAME_LENGTH = 50
export const MAX_BIO_LENGTH = 500
export const MAX_AVATAR_BYTES = 8 * 1024 * 1024
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp']

async function readUser(res: Response, fallback: string): Promise<User> {
  const body = (await res.json().catch(() => ({}))) as { user?: User; error?: string }
  if (!res.ok || !body.user) throw new Error(body.error ?? fallback)
  return body.user
}

// Saves the logged-in user's public profile name and bio; blank clears a field.
export async function updateProfile(fields: { displayName: string; bio: string }): Promise<User> {
  const res = await fetch('/api/auth/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  })
  return readUser(res, 'Could not save your profile')
}

export async function uploadAvatar(file: Blob): Promise<User> {
  const res = await fetch('/api/auth/me/avatar', {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  return readUser(res, 'Could not upload your picture')
}

export async function removeAvatar(): Promise<User> {
  return readUser(await fetch('/api/auth/me/avatar', { method: 'DELETE' }), 'Could not remove your picture')
}

// Checked before uploading so people get a quick, clear message; the api checks again.
export function avatarFileError(file: { type: string; size: number }): string | null {
  if (!AVATAR_TYPES.includes(file.type)) return 'Choose a PNG, JPEG or WebP image'
  if (file.size > MAX_AVATAR_BYTES) return 'Choose an image of 8 MB or less'
  return null
}
