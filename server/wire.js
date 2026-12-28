// One framed byte stream per authenticated SSH connection. Never accept a network address.
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(id)
// What a device is called: one printable line of at most 40 characters. Names may repeat, ids never do.
export const plainName = s => typeof s === 'string' ? [...s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() : ''
// '*' lets a host accept every client registered on its hub.
export const validAllow = list => Array.isArray(list) && list.length <= 100 && list.every(id => id === '*' || validId(id))
export const permits = (list, id) => list.includes(id) || list.includes('*')
export function wire(input, output, receive, close) {
  let tail = '', closed = false
  function stop() {
    if (closed) return
    closed = true
    close()
  }
  input.on('end', stop).on('error', stop).on('close', stop)
  output.on('error', stop)
  input.setEncoding('utf8').on('data', chunk => {
    try {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()
      if (tail.length > 65536) return stop()
      for (const line of lines) {
        if (closed) break
        if (line.length > 65536) return stop()
        receive(JSON.parse(line))
      }
    } catch { stop() }
  })
  return msg => {
    if (closed) return false
    if (output.writableLength > 16 * 1024 * 1024) { stop(); return false }
    return output.write(JSON.stringify(msg) + '\n')
  }
}
export function transmit(send, id, chunk) {
  for (let i=0; i<chunk.length; i+=32768)
    send({op:'data',id,body:chunk.subarray(i,i+32768).toString('base64')})
}
