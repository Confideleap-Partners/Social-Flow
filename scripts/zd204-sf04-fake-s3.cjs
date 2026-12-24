// Test-only, file-backed fake of the S3 surface that writeR2Upload/matchesR2Upload
// (real app code, unmodified) and the live-check/worker scripts call: send(),
// middlewareStack.add(), destroy(). Backed by a directory so separate forked
// processes (the interrupt/recover/cleanup phases) see the same object store, the
// way they'd see the same real R2 bucket. NOT acceptance evidence -- only exists to
// let the dry run catch setup errors without hitting the real R2 bucket.
const fs = require('node:fs');
const path = require('node:path');

function notFound(name) {
  const error = new Error(name);
  error.name = name;
  error.$metadata = { httpStatusCode: 404 };
  return error;
}

function objectPaths(root, key) {
  const base = path.join(root, encodeURIComponent(key));
  return { body: `${base}.body`, meta: `${base}.meta.json` };
}

class FakeS3Client {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
    this.middlewares = [];
  }

  get middlewareStack() {
    return { add: (mw) => this.middlewares.push(mw) };
  }

  async send(command) {
    const commandName = command.constructor.name;
    const base = (args) => this._dispatch(commandName, args.input);
    let next = base;
    for (const mw of this.middlewares) {
      const wrapped = mw(next, { commandName });
      next = wrapped;
    }
    return next({ input: command.input });
  }

  async _dispatch(commandName, input) {
    const { body, meta } = objectPaths(this.root, input.Key);
    if (commandName === 'PutObjectCommand') {
      if (input.IfNoneMatch === '*' && fs.existsSync(body)) {
        const error = new Error('PreconditionFailed');
        error.name = 'PreconditionFailed';
        error.$metadata = { httpStatusCode: 412 };
        throw error;
      }
      const data = Buffer.isBuffer(input.Body) ? input.Body : Buffer.from(input.Body);
      fs.writeFileSync(body, data);
      fs.writeFileSync(meta, JSON.stringify({ ContentType: input.ContentType, Metadata: input.Metadata ?? {} }));
      return {};
    }
    if (commandName === 'HeadObjectCommand') {
      if (!fs.existsSync(body)) throw notFound('NotFound');
      const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
      return { ContentLength: fs.statSync(body).size, ContentType: info.ContentType, Metadata: info.Metadata };
    }
    if (commandName === 'GetObjectCommand') {
      if (!fs.existsSync(body)) throw notFound('NoSuchKey');
      const data = fs.readFileSync(body);
      return { Body: { transformToByteArray: async () => data } };
    }
    if (commandName === 'DeleteObjectCommand') {
      fs.rmSync(body, { force: true });
      fs.rmSync(meta, { force: true });
      return {};
    }
    throw new Error(`FakeS3Client: unsupported command ${commandName}`);
  }

  destroy() {}
}

module.exports = { FakeS3Client };
