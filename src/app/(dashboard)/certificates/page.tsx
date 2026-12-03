import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/assessment-prisma.server'
import { Certificates } from '@/components/certificates/Certificates'
export default async function CertificatesPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) redirect('/login')
  if (session.user.role === 'OBSERVER') redirect('/')
  const classes = await prisma.classWorkspace.findMany({ where: session.user.role === 'ADMIN' ? {} : { members: { some: { userId: session.user.id } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  return <Certificates classes={classes} userId={session.user.id} />
}
