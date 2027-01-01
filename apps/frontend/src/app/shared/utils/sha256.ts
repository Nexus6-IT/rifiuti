// SHA-256 (FIPS 180-4) sincrono, esadecimale, sul testo in UTF-8. Serve a confrontare il contenuto di un invio con
// l'hash scritto nello storico dal backend; `crypto.subtle` e' asincrono e il dettaglio FIR decide in un template.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const ruota = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

export function sha256Hex(testo: string): string {
  const dati = new TextEncoder().encode(testo)
  // Messaggio + 0x80 + zeri + lunghezza in bit su 64 bit, a blocchi di 64 byte.
  const blocchi = new Uint8Array(Math.ceil((dati.length + 9) / 64) * 64)
  blocchi.set(dati)
  blocchi[dati.length] = 0x80
  const vista = new DataView(blocchi.buffer)
  vista.setUint32(blocchi.length - 8, Math.floor(dati.length / 0x20000000))
  vista.setUint32(blocchi.length - 4, (dati.length << 3) >>> 0)

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const W = new Uint32Array(64)
  for (let inizio = 0; inizio < blocchi.length; inizio += 64) {
    for (let t = 0; t < 16; t++) W[t] = vista.getUint32(inizio + t * 4)
    for (let t = 16; t < 64; t++) {
      const s0 = ruota(W[t - 15], 7) ^ ruota(W[t - 15], 18) ^ (W[t - 15] >>> 3)
      const s1 = ruota(W[t - 2], 17) ^ ruota(W[t - 2], 19) ^ (W[t - 2] >>> 10)
      W[t] = W[t - 16] + s0 + W[t - 7] + s1
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let t = 0; t < 64; t++) {
      const S1 = ruota(e, 6) ^ ruota(e, 11) ^ ruota(e, 25)
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[t] + W[t]) >>> 0
      const S0 = ruota(a, 2) ^ ruota(a, 13) ^ ruota(a, 22)
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    ;[a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] += v))
  }
  return Array.from(H, v => v.toString(16).padStart(8, '0')).join('')
}
