import { handleProxy } from '@/server/bff';
import { bffConfig } from '@/server/config';

type Context = { params: Promise<{ path: string[] }> };

const forward = async (req: Request, { params }: Context) => handleProxy(req, (await params).path, bffConfig());

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
