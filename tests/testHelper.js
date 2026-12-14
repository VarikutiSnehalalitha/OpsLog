'use strict';

process.env.NODE_ENV = 'test';

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const config = require('../config/environment');
const { createApp } = require('../app');

function createTestContext() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opslog-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const uploadDir = path.join(tmpDir, 'uploads');
  const backupDir = path.join(tmpDir, 'backups');
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  config.uploadDir = uploadDir;
  config.backupDir = backupDir;

  const { app, server, io, db, cleanup } = createApp({ dbPath, enableTimers: false });

  async function setupAdmin({
    name = 'Admin Lead',
    email = 'admin@opslog.local',
    password = 'StrongPassword123!',
    organization_name = 'Test Ops Team',
  } = {}) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/setup').send({
      name,
      email,
      password,
      organization_name,
    });
    return {
      agent,
      res,
      user: res.body?.data?.user,
      csrfToken: res.body?.data?.csrfToken,
    };
  }

  async function createAndLoginMember(adminAgent, adminCsrf, {
    name = 'Team Member',
    email = 'member@opslog.local',
    password = 'MemberPassword123!',
    role = 'Team Member',
    job_title = 'Operator',
  } = {}) {
    const createRes = await adminAgent
      .post('/api/team')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name, email, password, role, job_title });

    const memberAgent = request.agent(app);
    const loginRes = await memberAgent.post('/api/auth/login').send({ email, password });

    return {
      createRes,
      agent: memberAgent,
      user: loginRes.body?.data?.user,
      csrfToken: loginRes.body?.data?.csrfToken,
    };
  }

  function teardown() {
    cleanup();
    try {
      server.close();
    } catch {
      // ignore
    }
    try {
      db.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows file handle delay
    }
  }

  return {
    app,
    db,
    dbPath,
    tmpDir,
    uploadDir,
    backupDir,
    setupAdmin,
    createAndLoginMember,
    teardown,
  };
}

module.exports = { createTestContext };
