const TYPEAHEAD_RESET_MS = 1000

interface TypeaheadState {
  buffer: string
  time: number
}

const states = new WeakMap<HTMLSelectElement, TypeaheadState>()

function normalize(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .toLocaleLowerCase()
}

export function nextTypeaheadIndex(
  labels: string[],
  current: number,
  buffer: string,
) {
  const query = normalize(buffer)
  if (!query) return -1
  const names = labels.map(normalize)
  const repeated = [...query].every((character) => character === query[0])
  const prefix = repeated ? query[0] : query
  const start = repeated ? current + 1 : 0
  for (let offset = 0; offset < names.length; offset += 1) {
    const index = (Math.max(start, 0) + offset) % names.length
    if (names[index].startsWith(prefix)) return index
  }
  return -1
}

function handleKeydown(event: KeyboardEvent) {
  const select = event.target
  if (
    !(select instanceof HTMLSelectElement) ||
    select.multiple ||
    select.disabled ||
    event.key.length !== 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.isComposing
  ) {
    return
  }
  const previous = states.get(select)
  const active =
    previous !== undefined &&
    event.timeStamp - previous.time < TYPEAHEAD_RESET_MS
  if (event.key === ' ' && !active) return
  const buffer = active ? previous.buffer + event.key : event.key
  states.set(select, { buffer, time: event.timeStamp })
  const options = Array.from(select.options)
  const index = nextTypeaheadIndex(
    options.map((option) => (option.disabled ? '' : option.text)),
    select.selectedIndex,
    buffer,
  )
  event.preventDefault()
  if (index < 0 || index === select.selectedIndex) return
  select.selectedIndex = index
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export function installSelectTypeahead() {
  document.addEventListener('keydown', handleKeydown, true)
}
