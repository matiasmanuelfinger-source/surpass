import { handleSecondFactorEnable } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const POST = (req: Request) => handleSecondFactorEnable(req, bffConfig());
