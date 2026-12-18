import { handleResetPassword } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const POST = (req: Request) => handleResetPassword(req, bffConfig());
