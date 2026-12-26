import { handlePasswordHelp } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const POST = (req: Request) => handlePasswordHelp(req, bffConfig());
