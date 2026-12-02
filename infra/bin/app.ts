import * as cdk from 'aws-cdk-lib';
import { BmsStack } from '../lib/bms-stack';

const app = new cdk.App();
new BmsStack(app, 'BmsStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
  },
  description: 'BMS IoT Dashboard — IoT Core, Timestream, DynamoDB, Step Functions, Bedrock',
});
