import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AssessmentError, lockAssessmentQueue, queueAssessmentInTransaction } from './assessment-data.server'
import { parseExportOptions } from './team-export'

export const classAssessmentSchema = z.object({
  classId: z.string().min(1).max(100).refine(id => id !== 'all', 'Choose a specific course.'),
  requestId: z.string().uuid(), from: z.string(), to: z.string(),
  mode: z.enum(['EXAM', 'PRACTICE']), references: z.string().max(20000).optional(),
}).strict()
export type ClassAssessmentInput = z.infer<typeof classAssessmentSchema>
export type ClassAssessmentResult = {
  batchId: string; classId: string; queued: number; reused: number; skipped: number;
  students: { studentId: string; name: string; outcome: 'queued' | 'reused' | 'skipped'; assessmentId?: string; message: string }[];
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export async function queueClassAssessments(db: PrismaClient, user: { id: string; role: string }, raw: unknown): Promise<ClassAssessmentResult> {
  if (user.role !== 'ADMIN') throw new AssessmentError('Only instructional staff can generate assessments for a class.', 403)
  const input = classAssessmentSchema.parse(raw)
  const dates = parseExportOptions(new URLSearchParams({ from: input.from, to: input.to }))
  // Repeating a request after a lost response reuses its saved versions, even if the
  // worker already finished them. No schema change or client-supplied roster is needed.
  const batchId = 'class-' + hash(JSON.stringify([user.id, input.classId, input.requestId])).slice(0, 32) + '-'
  return db.$transaction(async tx => {
    await lockAssessmentQueue(tx)
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR SHARE`
    const current = await tx.user.findUnique({ where: { id: user.id }, select: { role: true } })
    if (current?.role !== 'ADMIN') throw new AssessmentError('Instructional staff access is required.', 403)
    await tx.$queryRaw`SELECT id FROM "ClassWorkspace" WHERE id=${input.classId} FOR SHARE`
    const course = await tx.classWorkspace.findUnique({ where: { id: input.classId }, select: {
      archivedAt: true, members: { where: { user: { role: { in: ['MEMBER', 'TEAM_LEAD'] } } },
        orderBy: { userId: 'asc' }, select: { user: { select: { id: true, firstName: true, lastName: true } } } },
    } })
    if (!course) throw new AssessmentError('Course unavailable.', 404)
    if (course.archivedAt) throw new AssessmentError('Archived courses are read only.', 409)
    if (course.members.length > 500) throw new AssessmentError('Class batches support up to 500 enrolled students.', 400)
    const saved = await tx.assessment.findFirst({ where: { id: { startsWith: batchId }, classWorkspaceId: input.classId } })
    if (saved && (saved.mode !== input.mode || saved.from !== dates.from || saved.to !== dates.to || saved.references !== (input.references?.trim() || null))) throw new AssessmentError('This class request was already used with different settings. Start a new batch.', 409)
    const result: ClassAssessmentResult = { batchId, classId: input.classId, queued: 0, reused: 0, skipped: 0, students: [] }
    for (const { user: student } of course.members) {
      const name = `${student.firstName} ${student.lastName}`
      try {
        const { assessment, reused } = await queueAssessmentInTransaction(tx, user, { ...input, ...dates, studentId: student.id }, batchId + hash(student.id).slice(0, 24))
        const outcome = reused ? 'reused' : 'queued'
        result[outcome]++
        result.students.push({ studentId: student.id, name, outcome, assessmentId: assessment.id, message: reused ? 'Existing version from this request retained.' : 'Queued for generation.' })
      } catch (error) {
        // Expected per-student eligibility failures do not block the rest of the class.
        // An unexpected database failure aborts the whole transaction, not a partial batch.
        if (!(error instanceof AssessmentError)) throw error
        result.skipped++
        result.students.push({ studentId: student.id, name, outcome: 'skipped', message: error.message })
      }
    }
    return result
  }, { timeout: 60_000, maxWait: 15_000 })
}
