import { handleLogin, handleLogout } from '@/server/bff';
import { bffConfig } from '@/server/config';

export const POST = (req: Request) => handleLogin(req, bffConfig());
export const DELETE = (req: Request) => handleLogout(req, bffConfig());
