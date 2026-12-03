import { z } from 'zod'

const text = (max: number) => z.string().trim().max(max)
const asset = z.string().max(100).nullable().default(null)
export const certificateConfigSchema = z.object({
  title: text(70).min(1), program: text(90).min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s, 'Choose a valid date.'),
  instructor: text(65).min(1), instructorTitle: text(70), representative: text(65), representativeTitle: text(70),
  organization: text(75).min(1), organizationText: text(1500).min(1), partner: text(75), partnerText: text(1500),
  requirements: text(1800).min(1), baselineId: asset, logoId: asset, partnerLogoId: asset, signatureId: asset, partnerSignatureId: asset,
}).strict()
export type CertificateConfig = z.infer<typeof certificateConfigSchema>
export const defaultCertificateConfig: CertificateConfig = {
  title: 'Certificate of Achievement', program: 'Cyber Career Challenge', date: '', instructor: '', instructorTitle: 'Instructor', representative: '', representativeTitle: '',
  organization: 'NCyTE Center', organizationText: '', partner: 'Center for Cyber and AI', partnerText: '', requirements: '',
  baselineId: null, logoId: null, partnerLogoId: null, signatureId: null, partnerSignatureId: null,
}
export const certificateSelectionSchema = z.array(z.object({ ticketId: z.string().min(1).max(100), linkId: z.string().min(1).max(100), roleId: z.string().min(1).max(100), summary: text(180).min(1) }).strict()).min(1).max(4)
export type CertificateSelection = z.infer<typeof certificateSelectionSchema>
export type CertificateAccomplishment = { ticketId: string; title: string; summary: string; type: string; code: string; wording: string; roleCode: string; role: string }
export type CertificateSnapshot = {
  format: 1; config: CertificateConfig; templateRevision: number; studentName: string; teamName: string; className: string;
  finalDiagramId: string; accomplishments: CertificateAccomplishment[]; assetIds: string[];
}
export class CertificateError extends Error { constructor(message: string, readonly status = 400) { super(message) } }

// Conservative line budget before approval. The print page additionally checks actual
// rendered dimensions and blocks printing if local fonts or image layout overflow.
export function certificateFit(items: CertificateAccomplishment[]) {
  const lines = (value: string, width: number) => value.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0)
  const height = items.reduce((sum, t) => sum + 26 + lines(t.title, 48) * 18 + lines(t.summary, 70) * 17.5 + lines(`${t.type} ${t.code} · ${t.wording}`, 70) * 17.5 + lines(`${t.roleCode} · ${t.role}`, 65) * 15, 0)
  if (items.length < 1 || items.length > 4 || height > 530) throw new CertificateError('These accomplishments exceed the certificate space. Choose fewer items or shorten the contribution summaries. Official DCWF wording is never shortened.')
  return height
}

// Accept only PNG/JPEG raster images. No SVG/script or user-controlled filesystem path.
export function certificateImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new CertificateError('Choose a PNG or JPEG up to 5 MB.')
  let width = 0, height = 0, mime = ''
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii', 12, 16) === 'IHDR') {
    width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20); mime = 'image/png'
    if (!bytes.subarray(-12, -8).equals(Buffer.alloc(4)) || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') throw new CertificateError('Incomplete PNG image.')
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9) {
    mime = 'image/jpeg'; let p = 2
    while (p + 4 <= bytes.length) {
      if (bytes[p++] !== 0xff) break
      while (bytes[p] === 0xff) p++
      const marker = bytes[p++]; if (marker === 0xda || marker === 0xd9) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      const length = bytes.readUInt16BE(p); if (length < 2 || p + length > bytes.length) break
      if ([0xc0,0xc1,0xc2].includes(marker) && length >= 8) { height = bytes.readUInt16BE(p + 3); width = bytes.readUInt16BE(p + 5); break }
      p += length
    }
  }
  if (!width || !height || width > 16000 || height > 16000 || width * height > 40_000_000) throw new CertificateError('Use a valid PNG or JPEG no larger than 40 megapixels (16,000 pixels per side).')
  return { width, height, mime }
}
