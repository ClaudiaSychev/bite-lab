interface Props {
  url: string | null
  // Used for the fallback initial when there's no picture.
  name: string
  size: 'sm' | 'lg'
}

const SIZES = { sm: 'h-8 w-8 text-sm', lg: 'h-20 w-20 text-3xl' }

// A profile picture, or the first letter of the name in a circle when there isn't one.
// Decorative: the name is always shown or announced next to it.
function Avatar({ url, name, size }: Props) {
  const classes = `${SIZES[size]} shrink-0 rounded-full`
  if (url) return <img src={url} alt="" className={`${classes} object-cover`} />
  const initial = [...name.replace(/^@/, '')][0]?.toUpperCase() ?? '?'
  return (
    <span
      aria-hidden="true"
      className={`${classes} flex items-center justify-center bg-gray-200 font-semibold text-gray-600`}
    >
      {initial}
    </span>
  )
}

export default Avatar
