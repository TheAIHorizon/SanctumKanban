import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/assessment-prisma.server'
import { AssessmentError } from '@/lib/assessment-data.server'
import { queueClassAssessments } from '@/lib/assessment-batch.server'
export const maxDuration = 90
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Instructional staff access required.' }, { status: 403 })
  if (request.headers.get('origin') !== new URL(process.env.NEXTAUTH_URL || request.url).origin) return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  try {
    const body = await request.text()
    if (body.length > 100_000) return NextResponse.json({ error: 'Request is too large.' }, { status: 413 })
    const result = await queueClassAssessments(prisma, session.user, JSON.parse(body))
    return NextResponse.json(result, { status: 202, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return NextResponse.json({ error: error instanceof AssessmentError ? error.message : 'Class generation could not be queued. Retry the same request; saved versions will not be duplicated.' }, { status: error instanceof AssessmentError ? error.status : 400 })
  }
}
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'ADMIN') return NextResponse.json({ error: 'Instructional staff access required.' }, { status: 403 })
  const classId = request.nextUrl.searchParams.get('classId') || '', batchId = request.nextUrl.searchParams.get('batchId') || ''
  if (!/^class-[a-f0-9]{32}-$/.test(batchId) || !classId || classId.length > 100) return NextResponse.json({ error: 'Invalid batch.' }, { status: 400 })
  const items = await prisma.assessment.findMany({ where: { classWorkspaceId: classId, id: { startsWith: batchId } }, select: { id: true, status: true }, take: 500 })
  return NextResponse.json({ items }, { headers: { 'Cache-Control': 'private, no-store' } })
}
