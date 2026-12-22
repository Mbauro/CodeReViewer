#!/usr/bin/env bash
# Creates a small Fastify + client git repo used by tests and demos.
#   main    : users API (GET /api/users, GET /api/users/:id, DELETE /api/users/:id) + client
#   feature : adds POST /api/users/:id/avatar (+ service method + client call),
#             modifies getUser, removes deleteUser (route + service + client)
set -euo pipefail
OUT="${1:-$(cd "$(dirname "$0")" && pwd)/out}"
rm -rf "$OUT"
mkdir -p "$OUT/src/routes" "$OUT/src/services" "$OUT/client"
cd "$OUT"
git init -q -b main
git config user.email "fixture@example.com"
git config user.name "Fixture"

cat > package.json <<'EOF'
{ "name": "fixture-app", "type": "module", "dependencies": { "fastify": "^5.0.0" } }
EOF

cat > src/server.ts <<'EOF'
import Fastify from 'fastify';
import usersRoutes from './routes/users.js';

export function buildServer() {
  const app = Fastify();
  app.register(usersRoutes, { prefix: '/api' });
  app.get('/health', async () => ({ ok: true }));
  return app;
}
EOF

cat > src/services/userService.ts <<'EOF'
import { Db } from './db.js';

export class UserService {
  constructor(private db: Db) {}

  listUsers() {
    return this.db.all('users');
  }

  getUser(id: string) {
    return this.db.find('users', id);
  }

  deleteUser(id: string) {
    return this.db.remove('users', id);
  }
}
EOF

cat > src/services/db.ts <<'EOF'
export class Db {
  all(table: string) { return [] as unknown[]; }
  find(table: string, id: string) { return { id } as unknown; }
  remove(table: string, id: string) { return true; }
  update(table: string, id: string, data: unknown) { return { id, data }; }
}
EOF

cat > src/routes/users.ts <<'EOF'
import type { FastifyInstance } from 'fastify';
import { UserService } from '../services/userService.js';
import { Db } from '../services/db.js';

const service = new UserService(new Db());

async function getUserHandler(req: any) {
  return service.getUser(req.params.id);
}

export default async function usersRoutes(fastify: FastifyInstance) {
  fastify.get('/users', async () => service.listUsers());
  fastify.get('/users/:id', getUserHandler);
  fastify.delete('/users/:id', async (req: any) => service.deleteUser(req.params.id));
}
EOF

cat > client/api.ts <<'EOF'
const BASE = 'http://localhost:3000';

export async function fetchUsers() {
  const res = await fetch(`${BASE}/api/users`);
  return res.json();
}

export async function fetchUser(id: string) {
  const res = await fetch(`${BASE}/api/users/${id}`);
  return res.json();
}

export async function removeUser(id: string) {
  return fetch(`${BASE}/api/users/${id}`, { method: 'DELETE' });
}
EOF

git add -A && git commit -qm "Initial users API"

git checkout -q -b feature

cat > src/services/userService.ts <<'EOF'
import { Db } from './db.js';

export class UserService {
  constructor(private db: Db) {}

  listUsers() {
    return this.db.all('users');
  }

  getUser(id: string) {
    const user = this.db.find('users', id);
    if (!user) throw new Error('User not found');
    return user;
  }

  updateAvatar(id: string, url: string) {
    this.getUser(id);
    return this.db.update('users', id, { avatar: url });
  }
}
EOF

cat > src/routes/users.ts <<'EOF'
import type { FastifyInstance } from 'fastify';
import { UserService } from '../services/userService.js';
import { Db } from '../services/db.js';

const service = new UserService(new Db());

async function getUserHandler(req: any) {
  return service.getUser(req.params.id);
}

async function uploadAvatarHandler(req: any) {
  return service.updateAvatar(req.params.id, req.body.url);
}

export default async function usersRoutes(fastify: FastifyInstance) {
  fastify.get('/users', async () => service.listUsers());
  fastify.get('/users/:id', getUserHandler);
  fastify.route({ method: 'POST', url: '/users/:id/avatar', handler: uploadAvatarHandler });
}
EOF

cat > client/api.ts <<'EOF'
import axios from 'axios';

const BASE = 'http://localhost:3000';

export async function fetchUsers() {
  const res = await fetch(`${BASE}/api/users`);
  return res.json();
}

export async function fetchUser(id: string) {
  const res = await fetch(`${BASE}/api/users/${id}`);
  return res.json();
}

export async function setAvatar(id: string, url: string) {
  return axios.post(`${BASE}/api/users/${id}/avatar`, { url });
}
EOF

git add -A && git commit -qm "Add avatar upload, drop delete"
git checkout -q main
echo "$OUT"
