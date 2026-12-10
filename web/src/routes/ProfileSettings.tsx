import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link } from 'react-router'
import {
  AVATAR_TYPES,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  avatarFileError,
  removeAvatar,
  updateProfile,
  uploadAvatar,
} from '../account/api.ts'
import Avatar from '../account/Avatar.tsx'
import { useAuth, type User } from '../auth/auth-context.ts'
import { displayNameOf, profilePath } from '../recipes/api.ts'

// Picture changes save straight away; name and bio save with the form's Save button.
function PictureSettings({ user, onChange }: { user: User; onChange: (user: User) => void }) {
  const [busy, setBusy] = useState<'uploading' | 'removing' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function run(kind: 'uploading' | 'removing', action: () => Promise<User>) {
    setBusy(kind)
    setError(null)
    try {
      onChange(await action())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setBusy(null)
    }
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = '' // so choosing the same file again still triggers a change
    if (!file) return
    const problem = avatarFileError(file)
    if (problem) {
      setError(problem)
      return
    }
    void run('uploading', () => uploadAvatar(file))
  }

  return (
    <section aria-labelledby="picture-heading" className="flex flex-wrap items-center gap-4">
      <h2 id="picture-heading" className="sr-only">
        Profile picture
      </h2>
      <Avatar url={user.avatarUrl} name={displayNameOf(user)} size="lg" />
      <div className="flex flex-col gap-1 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <label className="cursor-pointer rounded border border-gray-300 px-3 py-1 hover:bg-gray-50">
            {busy === 'uploading' ? 'Uploading…' : user.avatarUrl ? 'Change picture' : 'Upload picture'}
            <input
              type="file"
              accept={AVATAR_TYPES.join(',')}
              onChange={choose}
              disabled={busy !== null}
              className="sr-only"
            />
          </label>
          {user.avatarUrl && (
            <button
              type="button"
              onClick={() => void run('removing', removeAvatar)}
              disabled={busy !== null}
              className="text-red-700 underline disabled:opacity-50"
            >
              {busy === 'removing' ? 'Removing…' : 'Remove picture'}
            </button>
          )}
        </div>
        <p className="text-gray-500">PNG, JPEG or WebP, up to 8 MB.</p>
        {error && (
          <p role="alert" className="text-red-600">
            {error}
          </p>
        )}
      </div>
    </section>
  )
}

function DetailsForm({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName ?? '')
  const [bio, setBio] = useState(user.bio ?? '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null)
  const bioLength = [...bio].length

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setMessage(null)
    try {
      const saved = await updateProfile({ displayName, bio })
      onSaved(saved)
      setDisplayName(saved.displayName ?? '')
      setBio(saved.bio ?? '')
      setMessage({ kind: 'saved', text: 'Profile saved' })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not save your profile' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <label htmlFor="display-name" className="font-medium">
          Public profile name
        </label>
        <input
          id="display-name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          placeholder={`@${user.username}`}
          aria-describedby="display-name-hint"
          className="rounded border border-gray-300 px-2 py-1"
        />
        <p id="display-name-hint" className="text-sm text-gray-500">
          Leave blank to show @{user.username}.
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="bio" className="font-medium">
          Bio
        </label>
        <textarea
          id="bio"
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          rows={4}
          aria-describedby="bio-hint"
          className="rounded border border-gray-300 px-2 py-1"
        />
        <p id="bio-hint" className={`text-sm ${bioLength > MAX_BIO_LENGTH ? 'text-red-600' : 'text-gray-500'}`}>
          {bioLength}/{MAX_BIO_LENGTH} characters
        </p>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={saving || bioLength > MAX_BIO_LENGTH}
          className="rounded bg-gray-900 px-4 py-1.5 text-white disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {message && (
          <p
            role={message.kind === 'error' ? 'alert' : 'status'}
            className={message.kind === 'error' ? 'text-red-600' : 'text-green-700'}
          >
            {message.text}
          </p>
        )}
      </div>
    </form>
  )
}

// The logged-in user's profile settings. Behind RequireAuth.
function ProfileSettings() {
  const { user, updateUser } = useAuth()

  useEffect(() => {
    const previous = document.title
    document.title = 'Profile settings · Recipe Lab'
    return () => {
      document.title = previous
    }
  }, [])

  if (!user) return null
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-3xl font-bold">Profile settings</h1>
      <p className="mt-2 text-gray-600">
        Shown to everyone on{' '}
        <Link to={profilePath(user.username)} className="underline">
          your public profile
        </Link>
        .
      </p>
      <div className="mt-6 flex flex-col gap-8">
        <PictureSettings user={user} onChange={updateUser} />
        {/* Keyed by user so logging in as someone else can't show the previous user's values. */}
        <DetailsForm key={user.id} user={user} onSaved={updateUser} />
      </div>
    </main>
  )
}

export default ProfileSettings
