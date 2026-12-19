import { handleSecondFactorSetup } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const POST = (req: Request) => handleSecondFactorSetup(req, bffConfig());
