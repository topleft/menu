#!/usr/bin/env node

/**
 * Modern S3 deployment script using AWS SDK v3
 * Replaces gatsby-plugin-s3 to eliminate security vulnerabilities
 */

const { S3Client, PutObjectCommand, CopyObjectCommand, DeleteObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { CloudFrontClient, CreateInvalidationCommand } = require('@aws-sdk/client-cloudfront');
const fs = require('fs').promises;
const path = require('path');
const mime = require('mime-types');
const crypto = require('crypto');

class S3Deployer {
  constructor(bucketName, region = 'us-east-1', distributionId = null) {
    this.bucketName = bucketName;
    this.distributionId = distributionId;
    this.s3Client = new S3Client({ region });
    this.cloudFrontClient = distributionId ? new CloudFrontClient({ region }) : null;
  }

  async deployDirectory(localDir) {
    console.log(`🚀 Deploying ${localDir} to s3://${this.bucketName}`);
    
    const files = await this.getFilesRecursively(localDir);
    const existingObjects = await this.listS3Objects();
    const localKeys = files.map(f => path.relative(localDir, f).replace(/\\/g, '/'));
    if (localKeys.some(key => key.startsWith('deleted/'))) {
      throw new Error('The deleted/ prefix is reserved for archived objects.');
    }
    
    let uploaded = 0;
    let skipped = 0;
    let failed = 0;
    let archived = 0;

    for (const file of files) {
      try {
        const key = path.relative(localDir, file).replace(/\\/g, '/');
        const shouldUpload = await this.shouldUploadFile(file, key, existingObjects);
        
        if (shouldUpload) {
          await this.uploadFile(file, key);
          uploaded++;
          console.log(`✅ Uploaded: ${key}`);
        } else {
          skipped++;
          console.log(`⏭️  Skipped: ${key} (unchanged)`);
        }
      } catch (error) {
        failed++;
        console.error(`❌ Failed to upload ${file}:`, error.message);
      }
    }

    const existingKeys = new Set(existingObjects.map(obj => obj.Key));
    const toArchive = existingObjects.filter(obj => !obj.Key.startsWith('deleted/') && !localKeys.includes(obj.Key));
    
    for (const obj of toArchive) {
      try {
        let archiveKey = `deleted/${obj.Key}`;
        while (existingKeys.has(archiveKey) || localKeys.includes(archiveKey)) {
          archiveKey = `deleted/${obj.Key}.${crypto.randomUUID()}`;
        }
        const copySource = [this.bucketName, ...obj.Key.split('/')]
          .map(part => encodeURIComponent(part).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))
          .join('/');
        await this.s3Client.send(new CopyObjectCommand({
          Bucket: this.bucketName,
          CopySource: copySource,
          Key: archiveKey,
        }));
        existingKeys.add(archiveKey);
        await this.s3Client.send(new DeleteObjectCommand({
          Bucket: this.bucketName,
          Key: obj.Key,
        }));
        archived++;
        console.log(`📦 Archived: ${obj.Key} -> ${archiveKey}`);
      } catch (error) {
        failed++;
        console.error(`❌ Failed to archive ${obj.Key}:`, error.message);
      }
    }

    console.log(`\n📊 Deployment Summary:`);
    console.log(`   Uploaded: ${uploaded} files`);
    console.log(`   Skipped: ${skipped} files`);
    console.log(`   Failed: ${failed} files`);
    console.log(`   Archived: ${archived} old files`);

    // Invalidate CloudFront if configured
    if (this.cloudFrontClient && this.distributionId && (uploaded > 0 || archived > 0)) {
      await this.invalidateCloudFront();
    }

    if (failed > 0) {
      throw new Error(`Deployment failed for ${failed} file(s).`);
    }

    console.log(`\n✨ Deployment complete!`);
  }

  async getFilesRecursively(dir) {
    const files = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...await this.getFilesRecursively(fullPath));
      } else {
        files.push(fullPath);
      }
    }

    return files;
  }

  async listS3Objects() {
    const objects = [];
    let continuationToken;

    do {
      const command = new ListObjectsV2Command({
        Bucket: this.bucketName,
        ContinuationToken: continuationToken,
      });

      const response = await this.s3Client.send(command);
      if (response.Contents) {
        objects.push(...response.Contents);
      }
      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return objects;
  }

  async shouldUploadFile(filePath, key, existingObjects) {
    const existingObject = existingObjects.find(obj => obj.Key === key);
    if (!existingObject) return true;

    // Compare ETags (MD5 hash)
    const fileContent = await fs.readFile(filePath);
    const localHash = crypto.createHash('md5').update(fileContent).digest('hex');
    const remoteHash = existingObject.ETag.replace(/"/g, '');

    return localHash !== remoteHash;
  }

  async uploadFile(filePath, key) {
    const fileContent = await fs.readFile(filePath);
    const contentType = mime.lookup(filePath) || 'application/octet-stream';

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: key,
      Body: fileContent,
      ContentType: contentType,
      CacheControl: this.getCacheControl(key),
    });

    await this.s3Client.send(command);
  }

  getCacheControl(key) {
    const ext = path.extname(key).toLowerCase();
    
    // Cache static assets for 1 year
    if (['.jpg', '.jpeg', '.png', '.gif', '.ico', '.svg', '.css', '.js'].includes(ext)) {
      return 'public, max-age=31536000, immutable';
    }
    
    // Cache HTML files for 1 hour
    if (ext === '.html' || key.endsWith('/')) {
      return 'public, max-age=3600';
    }

    // Default cache for other files
    return 'public, max-age=86400';
  }

  async invalidateCloudFront() {
    console.log(`☁️  Creating CloudFront invalidation...`);
    
    const command = new CreateInvalidationCommand({
      DistributionId: this.distributionId,
      InvalidationBatch: {
        Paths: {
          Quantity: 1,
          Items: ['/*'],
        },
        CallerReference: `gatsby-deploy-${Date.now()}`,
      },
    });

    const response = await this.cloudFrontClient.send(command);
    console.log(`✅ CloudFront invalidation created: ${response.Invalidation.Id}`);
  }
}

// CLI interface
async function main() {
  const bucketName = process.env.S3_BUCKET_NAME || 'topleft-menu-website';
  const region = process.env.AWS_REGION || 'us-east-1';
  const distributionId = process.env.CLOUDFRONT_DISTRIBUTION_ID;
  const buildDir = process.argv[2] || './public';

  try {
    const deployer = new S3Deployer(bucketName, region, distributionId);
    await deployer.deployDirectory(buildDir);
  } catch (error) {
    console.error('❌ Deployment failed:', error.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { S3Deployer };