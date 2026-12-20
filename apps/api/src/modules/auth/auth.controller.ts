import type { Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import type { LoginInput, RegisterInput } from '@hookrelay/contracts';
import type { AuthService } from './auth.service.js';

function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    if (part.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

export class AuthController {
  constructor(
    private readonly service: AuthService,
    private readonly env: Env,
  ) {}

  private setSessionCookie(res: Response, rawToken: string, expiresAt: Date): void {
    res.cookie(this.env.SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      secure: this.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
  }

  register = async (req: Request, res: Response): Promise<void> => {
    const result = await this.service.register(
      req.body as RegisterInput,
      req.header('user-agent'),
    );
    this.setSessionCookie(res, result.rawToken, result.expiresAt);
    res.status(201).json({
      data: {
        user: result.user,
        organization: result.organization,
      },
    });
  };

  login = async (req: Request, res: Response): Promise<void> => {
    const result = await this.service.login(req.body as LoginInput, req.header('user-agent'));
    this.setSessionCookie(res, result.rawToken, result.expiresAt);
    res.status(200).json({
      data: {
        user: result.user,
      },
    });
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    const rawToken = readCookie(req.header('cookie'), this.env.SESSION_COOKIE_NAME);
    await this.service.logout(rawToken);
    res.clearCookie(this.env.SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: this.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
    });
    res.status(204).send();
  };

  me = async (_req: Request, res: Response): Promise<void> => {
    const data = await this.service.me(res.locals.userId as string);
    res.status(200).json({ data });
  };
}
