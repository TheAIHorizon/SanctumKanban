// Synthetic fixtures only. Never run against the NAS or a real class database.
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { defaultCertificateConfig } from '../src/lib/certificates'
const base=process.env.GA_BASE_URL,url=new URL(process.env.DATABASE_URL||'file:///missing')
assert.equal(base,'http://127.0.0.1:3459');assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'55439');assert.equal(url.pathname,'/sanctum_ga_check')
const db=new PrismaClient({log:[]}),users:string[]=[],classes:string[]=[],ksats:string[]=[],roles:string[]=[]
let browser:any
async function main(){
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright')
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_PATH})
  const tag=randomUUID(),password=randomBytes(20).toString('base64url'),passwordHash=await bcrypt.hash(password,4)
  async function user(name:string,role:'ADMIN'|'MEMBER'|'OBSERVER'='MEMBER'){const u=await db.user.create({data:{firstName:name,lastName:'CertificateQA',email:`${name}-${tag}@example.invalid`,passwordHash,role}});users.push(u.id);return u}
  const adminUser=await user('Instructor','ADMIN'),studentUser=await user('Jordan'),otherUser=await user('Other'),observerUser=await user('Observer','OBSERVER')
  const course=await db.classWorkspace.create({data:{name:'Certificate QA '+tag,createdById:adminUser.id,members:{create:[adminUser,studentUser,otherUser].map(u=>({userId:u.id}))}}});classes.push(course.id)
  const team=await db.team.create({data:{name:'Synthetic team',classWorkspaceId:course.id,members:{create:[studentUser].map(u=>({userId:u.id}))}}})
  const secondTeam=await db.team.create({data:{name:'Other team',classWorkspaceId:course.id,members:{create:{userId:otherUser.id}}}})
  const role=await db.dcwfWorkRole.create({data:{code:'QA451-'+tag.slice(0,4),title:'System Administrator'}});roles.push(role.id)
  const ksat=await db.dcwfKsat.create({data:{ksatId:'QA499-'+tag.slice(0,4),type:'Task',description:'Design group policies and access control lists.',roles:{create:{workRoleId:role.id}}}});ksats.push(ksat.id)
  const ticket=await db.ticket.create({data:{title:'Configured Active Directory policies',description:'Applied policies and checked authorized and denied access.',status:'DONE',teamId:team.id,createdById:studentUser.id,assigneeId:studentUser.id,dcwfTasks:{create:{ksatId:ksat.id,createdById:adminUser.id}}},include:{dcwfTasks:true}})
  const otherTicket=await db.ticket.create({data:{title:'Another student work',status:'DONE',teamId:team.id,createdById:otherUser.id,assigneeId:otherUser.id,dcwfTasks:{create:{ksatId:ksat.id,createdById:otherUser.id}}},include:{dcwfTasks:true}})
  async function login(u:any){const ctx=await browser.newContext({baseURL:base,extraHTTPHeaders:{Origin:base!}});const csrf=await(await ctx.request.get('/api/auth/csrf')).json();await ctx.request.post('/api/auth/callback/credentials',{form:{csrfToken:csrf.csrfToken,email:u.email,password,json:'true'}});assert.equal((await(await ctx.request.get('/api/auth/session')).json()).user.id,u.id);return ctx}
  const admin=await login(adminUser),student=await login(studentUser),other=await login(otherUser),anon=await browser.newContext({baseURL:base})
  assert.equal((await anon.request.get('/api/certificates?classId='+course.id)).status(),401)
  const imagePage=await admin.newPage();await imagePage.setContent('<body style="margin:0;background:white"><svg width="900" height="300"><path d="M150 150H750" stroke="#315a6f" stroke-width="4"/><rect x="60" y="100" width="230" height="100" fill="#e9eef1"/><rect x="600" y="100" width="230" height="100" fill="#e9eef1"/><text x="100" y="155" font-size="24">Test gateway</text><text x="630" y="155" font-size="24">Test network</text></svg></body>');const png=await imagePage.locator('svg').screenshot();await imagePage.close()
  async function upload(ctx:any,kind:string,teamId=team.id){return ctx.request.post('/api/certificates/assets',{multipart:{classId:course.id,teamId,kind,file:{name:'synthetic.png',mimeType:'image/png',buffer:png}}})}
  assert.equal((await upload(student,'BASELINE')).status(),403);assert.equal((await upload(student,'FINAL',secondTeam.id)).status(),403)
  const baseline=await(await upload(admin,'BASELINE')).json(),final=await(await upload(student,'FINAL')).json(),signature=await(await upload(admin,'SIGNATURE')).json()
  assert.ok(baseline.id&&final.id&&signature.id)
  assert.equal((await student.request.get('/api/certificates/assets/'+signature.id)).status(),404)
  assert.equal((await other.request.get('/api/certificates/assets/'+final.id)).status(),404)
  assert.equal((await student.request.get('/api/certificates/assets/'+baseline.id)).status(),200)
  const bad=await admin.request.post('/api/certificates/assets',{multipart:{classId:course.id,kind:'BASELINE',file:{name:'bad.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg onload="alert(1)"/>')}}});assert.equal(bad.status(),400)
  const config={...defaultCertificateConfig,title:'Certificate of Achievement',program:'Cyber Career Challenge',date:'2026-12-02',instructor:'Example Instructor',organizationText:'Approved synthetic organization description.',partnerText:'Approved synthetic partner description.',requirements:'Configure identity services.\nVerify network access.\nDocument recovery procedures.',baselineId:baseline.id,signatureId:signature.id}
  assert.equal((await student.request.put('/api/certificates/template',{data:{classId:course.id,revision:0,config}})).status(),403)
  assert.equal((await admin.request.put('/api/certificates/template',{data:{classId:course.id,revision:0,config}})).status(),200)
  assert.equal((await admin.request.put('/api/certificates/template',{data:{classId:course.id,revision:0,config}})).status(),409)
  const selection=[{ticketId:ticket.id,linkId:ticket.dcwfTasks[0].id,roleId:role.id,summary:'Applied policies and verified access with test accounts.'}]
  const input={classId:course.id,teamId:team.id,studentId:studentUser.id,selection,action:'submit'}
  assert.equal((await other.request.post('/api/certificates',{data:input})).status(),403)
  assert.equal((await student.request.post('/api/certificates',{data:input,headers:{Origin:'https://untrusted.example'}})).status(),403)
  assert.equal((await student.request.post('/api/certificates',{data:{...input,selection:[{...selection[0],ticketId:otherTicket.id,linkId:otherTicket.dcwfTasks[0].id}]}})).status(),409)
  const page=await student.newPage(),errors:string[]=[];page.on('pageerror',(e:Error)=>errors.push(e.message))
  await page.goto(base+'/certificates');await page.getByLabel('Course',{exact:true}).selectOption(course.id);await page.getByLabel('Team',{exact:true}).selectOption(team.id)
  await page.getByRole('button',{name:'Add highlight',exact:true}).click();await page.getByLabel('Contribution summary',{exact:true}).fill(selection[0].summary)
  await page.getByRole('button',{name:'Save draft',exact:true}).click();await page.getByRole('status').filter({hasText:'Draft saved.'}).waitFor()
  await page.getByRole('button',{name:'Submit for instructor review',exact:true}).click();await page.getByRole('status').filter({hasText:'Submitted for instructor review.'}).waitFor()
  let record=await db.courseCertificate.findFirstOrThrow({where:{classWorkspaceId:course.id}})
  assert.equal(record.status,'SUBMITTED')
  assert.equal((await student.request.post('/api/certificates',{data:{...input,id:record.id,revision:record.revision,action:'issue'}})).status(),403)
  const exportUrl='/api/certificates/export?classId='+course.id+'&id='+record.id
  assert.equal((await other.request.get(exportUrl)).status(),404)
  assert.equal((await student.request.get('/api/certificates/export?classId='+course.id)).status(),403)
  const draftHtml=await(await student.request.get(exportUrl)).text();assert.ok(draftHtml.includes('DRAFT · NOT ISSUED'));assert.ok(!draftHtml.includes('Authorized instructor signature'))
  // Source edits invalidate approval until the student resubmits the changed snapshot.
  await db.ticket.update({where:{id:ticket.id},data:{title:'Updated verified policy configuration'}})
  assert.equal((await admin.request.post('/api/certificates',{data:{...input,id:record.id,revision:record.revision,action:'issue'}})).status(),409)
  let response=await student.request.post('/api/certificates',{data:{...input,id:record.id,revision:record.revision}});assert.equal(response.status(),200);record=await db.courseCertificate.findUniqueOrThrow({where:{id:record.id}})
  const adminPage=await admin.newPage();await adminPage.goto(base+'/certificates');await adminPage.getByLabel('Course',{exact:true}).selectOption(course.id);await adminPage.getByRole('button',{name:'Open version',exact:true}).click();await adminPage.getByRole('checkbox',{name:/I reviewed the saved/}).check();await adminPage.getByRole('button',{name:'Approve and issue',exact:true}).click();await adminPage.getByRole('status').filter({hasText:'Certificate issued and frozen.'}).waitFor()
  record=await db.courseCertificate.findUniqueOrThrow({where:{id:record.id}});assert.equal(record.status,'ISSUED');assert.equal(record.approvedById,adminUser.id)
  const frozen=await(await student.request.get(exportUrl)).text();assert.ok(frozen.includes('Authorized instructor signature'))
  await db.ticket.update({where:{id:ticket.id},data:{title:'Changed after issue',status:'DOING'}})
  await upload(student,'FINAL')
  assert.equal(await(await student.request.get(exportUrl)).text(),frozen)
  assert.equal((await admin.request.post('/api/certificates',{data:{...input,id:record.id,revision:record.revision,action:'save'}})).status(),409)
  await db.ticket.update({where:{id:ticket.id},data:{status:'DONE'}})
  const concurrent=await Promise.all([student.request.post('/api/certificates',{data:input}),student.request.post('/api/certificates',{data:input})])
  assert.deepEqual(concurrent.map(r=>r.status()).sort(),[200,409]);assert.equal(await db.courseCertificate.count({where:{classWorkspaceId:course.id,status:'SUBMITTED'}}),1)
  const batch=await(await admin.request.get('/api/certificates/export?classId='+course.id)).text();assert.ok(batch.includes('Partial class set'));assert.ok(batch.includes('Other CertificateQA'));assert.equal((batch.match(/<section class="panel front"/g)||[]).length,1)
  // A complete class set contains both students, exactly once, and no partial warning.
  await upload(admin,'FINAL',secondTeam.id)
  const secondWork=await db.ticket.create({data:{title:'Verified recovery procedure',status:'DONE',teamId:secondTeam.id,createdById:otherUser.id,assigneeId:otherUser.id,dcwfTasks:{create:{ksatId:ksat.id,createdById:otherUser.id}}},include:{dcwfTasks:true}})
  const secondInput={...input,teamId:secondTeam.id,studentId:otherUser.id,selection:[{...selection[0],ticketId:secondWork.id,linkId:secondWork.dcwfTasks[0].id,summary:'Completed and documented the recovery check.'}]}
  const secondSubmission=await(await admin.request.post('/api/certificates',{data:secondInput})).json();assert.ok(secondSubmission.id)
  assert.equal((await admin.request.post('/api/certificates',{data:{...secondInput,id:secondSubmission.id,revision:secondSubmission.revision,action:'issue'}})).status(),200)
  const fullBatch=await(await admin.request.get('/api/certificates/export?classId='+course.id)).text();assert.ok(!fullBatch.includes('Partial class set'));assert.equal((fullBatch.match(/<section class="panel front"/g)||[]).length,2)
  await mkdir('/tmp/sanctum-certificate-check',{recursive:true})
  const print=await admin.newPage();await print.goto(base+exportUrl+'&layout=reader');await print.waitForFunction(()=>!document.getElementById('print')?.hasAttribute('disabled'));await print.pdf({path:'/tmp/sanctum-certificate-check/reader.pdf',preferCSSPageSize:true,printBackground:true});await print.goto(base+exportUrl);await print.waitForFunction(()=>!document.getElementById('print')?.hasAttribute('disabled'));await print.pdf({path:'/tmp/sanctum-certificate-check/folded.pdf',preferCSSPageSize:true,printBackground:true})
  await print.goto(base+'/api/certificates/export?classId='+course.id);await print.waitForFunction(()=>!document.getElementById('print')?.hasAttribute('disabled'));await print.pdf({path:'/tmp/sanctum-certificate-check/class-folded.pdf',preferCSSPageSize:true,printBackground:true})
  await page.setViewportSize({width:390,height:844});if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)){console.log(await page.evaluate(()=>Array.from(document.querySelectorAll('body *')).filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,18).map(e=>({tag:e.tagName,cls:e.className,right:e.getBoundingClientRect().right}))));await page.screenshot({path:'/tmp/certificate-mobile.png',fullPage:true})}assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[])
  await db.classWorkspace.update({where:{id:course.id},data:{archivedAt:new Date()}})
  assert.equal((await upload(student,'FINAL')).status(),409)
  assert.equal((await student.request.post('/api/certificates',{data:input})).status(),409)
  assert.equal((await student.request.get(exportUrl)).status(),200)
  const original=await db.ticket.findUniqueOrThrow({where:{id:ticket.id}});assert.equal(original.assigneeId,studentUser.id)
  console.log('PASS: private uploads, class/team/role boundaries, origin checks, image validation, template revisions, own Done evidence, UI selection/submission/approval, stale-evidence refusal, immutable issued versions, signatures only after issue, partial class reporting, HTML/PDF layout, mobile fit and archived read-only behavior. Synthetic fixtures only.')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await browser?.close();await db.classWorkspace.deleteMany({where:{id:{in:classes}}});await db.user.deleteMany({where:{id:{in:users}}});await db.dcwfKsat.deleteMany({where:{id:{in:ksats}}});await db.dcwfWorkRole.deleteMany({where:{id:{in:roles}}});await db.$disconnect()})
