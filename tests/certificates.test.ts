import test from 'node:test'
import assert from 'node:assert/strict'
import { certificateConfigSchema, defaultCertificateConfig, certificateSelectionSchema, certificateFit, certificateImage, type CertificateSnapshot } from '../src/lib/certificates'
import { renderCertificates } from '../src/lib/certificate-print'
const config = { ...defaultCertificateConfig, date: '2026-12-02', instructor: 'Example Instructor', organizationText: 'Approved program text.', requirements: 'Configure and verify the network.' }
const item = { ticketId: 'ticket1', title: 'Configure access', summary: 'Checked policies with test accounts.', type: 'Task', code: '499', wording: 'Design group policies and access control lists.', roleCode: '451', role: 'System Administrator' }
test('certificate settings reject invalid dates and overlong printable fields',()=>{
  assert.ok(certificateConfigSchema.safeParse(config).success)
  assert.equal(certificateConfigSchema.safeParse({...config,date:'2026-02-30'}).success,false)
  assert.equal(certificateConfigSchema.safeParse({...config,requirements:'x'.repeat(1801)}).success,false)
  assert.equal(certificateConfigSchema.safeParse({...config,unexpected:true}).success,false)
})
test('certificate selection caps highlights and requires an actual role and contribution',()=>{
  const s={ticketId:'t',linkId:'l',roleId:'r',summary:'My contribution'}
  assert.ok(certificateSelectionSchema.safeParse([s]).success)
  assert.equal(certificateSelectionSchema.safeParse(Array(5).fill(s)).success,false)
  assert.equal(certificateSelectionSchema.safeParse([{...s,roleId:''}]).success,false)
  assert.equal(certificateSelectionSchema.safeParse([{...s,summary:' '}]).success,false)
})
test('server fit budget never truncates official wording',()=>{
  assert.ok(certificateFit([item])<530)
  assert.throws(()=>certificateFit([{...item,wording:'A very long official description. '.repeat(70)}]),/exceed/)
  assert.throws(()=>certificateFit([]),/exceed/)
})
test('private raster uploads reject SVG, broken PNG and oversized dimensions',()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1EAAAAASUVORK5CYII=','base64')
  assert.deepEqual(certificateImage(png),{width:1,height:1,mime:'image/png'})
  assert.throws(()=>certificateImage(Buffer.from('<svg onload="alert(1)"></svg>')),/valid/)
  assert.throws(()=>certificateImage(png.subarray(0,-3)),/Incomplete/)
  const huge=Buffer.from(png);huge.writeUInt32BE(20000,16);assert.throws(()=>certificateImage(huge),/megapixels/)
  assert.throws(()=>certificateImage(Buffer.alloc(5*1024*1024+1)),/5 MB/)
})
test('certificate output escapes personal/template text, marks drafts and labels incomplete class sets',()=>{
  const snapshot:CertificateSnapshot={format:1,config:{...config,organizationText:'<script>alert(1)</script>'},templateRevision:1,studentName:'A <img src=x>',teamName:'Example team',className:'Example class',finalDiagramId:'x',assetIds:[],accomplishments:[item]}
  const html=renderCertificates([{id:'test',status:'SUBMITTED',issuedAt:null,snapshot,images:{}}],true,['Missing <student>'])
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));assert.ok(!html.includes('<img src=x>'))
  assert.ok(html.includes('DRAFT · NOT ISSUED'));assert.ok(html.includes('Partial class set'));assert.ok(html.includes('Missing &lt;student&gt;'))
  assert.equal((html.match(/<section class="panel /g)||[]).length,4)
  assert.ok(html.includes('11in 17in'));assert.ok(html.includes('body.unfit .book{display:none}'))
})
