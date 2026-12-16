import type { AuthIdentity } from '@arkebraid/db';
import type { Actor, Project } from '@arkebraid/domain';
import type { Question, Task } from '@arkebraid/contracts';

declare module 'fastify' {
  interface Session {
    principalId?: string;
    workspaceId?: string;
    credentialVersion?: number;
    _csrf?: string;
    __fastifySessionMetadata?: { generation: string };
    mfaPending?: {
      principalId: string;
      workspaceId: string;
      credentialVersion: number;
      expiresAt: number;
    };
    oidcPending?: {
      state: string;
      nonce: string;
      codeVerifier: string;
      expiresAt: number;
    };
  }
  interface FastifyRequest {
    authIdentity: AuthIdentity | null;
    authMethod: 'session' | 'bearer' | null;
    authActor: Actor | null;
    authorizedProject: Project | null;
    authorizedTask: Task | null;
    authorizedQuestion: Question | null;
  }
}
export {};
