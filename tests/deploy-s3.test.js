const assert = require('node:assert/strict');
const test = require('node:test');
const { CopyObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { S3Deployer } = require('../deploy-s3');

function createDeployer(objects, send) {
  const deployer = new S3Deployer('test-bucket');
  deployer.getFilesRecursively = async () => [];
  deployer.listS3Objects = async () => objects.map(Key => ({ Key }));
  deployer.s3Client = { send };
  return deployer;
}

test('archives an obsolete object and invalidates CloudFront', async () => {
  const commands = [];
  const deployer = createDeployer(['old.html'], async command => commands.push(command));
  let invalidated = false;
  deployer.cloudFrontClient = {};
  deployer.distributionId = 'distribution';
  deployer.invalidateCloudFront = async () => { invalidated = true; };

  await deployer.deployDirectory('/tmp/build');

  assert.equal(commands[0].input.Key, 'deleted/old.html');
  assert.ok(commands[0] instanceof CopyObjectCommand);
  assert.ok(commands[1] instanceof DeleteObjectCommand);
  assert.equal(invalidated, true);
});

test('archives obsolete objects and leaves previous archives alone', async () => {
  const commands = [];
  const deployer = createDeployer(['a b/#.html', 'deleted/a b/#.html'], async command => commands.push(command));

  await deployer.deployDirectory('/tmp/build');

  assert.equal(commands.length, 2);
  assert.ok(commands[0] instanceof CopyObjectCommand);
  assert.equal(commands[0].input.CopySource, 'test-bucket/a%20b/%23.html');
  assert.match(commands[0].input.Key, /^deleted\/a b\/#\.html\./);
  assert.ok(commands[1] instanceof DeleteObjectCommand);
  assert.equal(commands[1].input.Key, 'a b/#.html');
});

test('does not remove the original if archiving fails', async () => {
  const commands = [];
  const deployer = createDeployer(['old.html'], async command => {
    commands.push(command);
    throw new Error('copy failed');
  });

  await assert.rejects(deployer.deployDirectory('/tmp/build'), /Deployment failed/);
  assert.equal(commands.length, 1);
  assert.ok(commands[0] instanceof CopyObjectCommand);
});

test('rejects local files in the reserved archive prefix', async () => {
  const commands = [];
  const deployer = createDeployer([], async command => commands.push(command));
  deployer.getFilesRecursively = async () => ['/tmp/build/deleted/old.html'];

  await assert.rejects(deployer.deployDirectory('/tmp/build'), /reserved/);
  assert.equal(commands.length, 0);
});