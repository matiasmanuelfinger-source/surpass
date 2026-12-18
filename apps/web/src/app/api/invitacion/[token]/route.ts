import { handleGuestUpdate } from '@/server/bff';
import { bffConfig } from '@/server/config';

type Context = { params: Promise<{ token: string }> };

export const POST = async (req: Request, { params }: Context) => handleGuestUpdate(req, (await params).token, bffConfig());
