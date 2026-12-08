import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { authorize } from '@/lib/board/sharing';
import { SharedCanvas } from '@/components/board/shared-canvas';
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const grant = await authorize(await headers(), token).catch(() => notFound());
    return <SharedCanvas token={token} name={grant.name}/>;
}
