import { handleLogoutEverywhere } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const DELETE = (req: Request) => handleLogoutEverywhere(req, bffConfig());
