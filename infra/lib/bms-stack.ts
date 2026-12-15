import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iot from 'aws-cdk-lib/aws-iot';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as snsSubscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as apigateway from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayIntegrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as timestream from 'aws-cdk-lib/aws-timestream';
import { Construct } from 'constructs';
import * as path from 'path';

export class BmsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ── DynamoDB ──────────────────────────────────────────────────────────
    const sensorTable = new dynamodb.Table(this, 'SensorReadings', {
      tableName: 'bms-sensor-readings',
      partitionKey: { name: 'zoneId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'timestamp', type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      stream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const connectionsTable = new dynamodb.Table(this, 'WsConnections', {
      tableName: 'bms-ws-connections',
      partitionKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const alertsTable = new dynamodb.Table(this, 'Alerts', {
      tableName: 'bms-alerts',
      partitionKey: { name: 'alertId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'timestamp', type: dynamodb.AttributeType.NUMBER },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const simStateTable = new dynamodb.Table(this, 'SimState', {
      tableName: 'bms-sim-state',
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ── SNS + SQS ─────────────────────────────────────────────────────────
    const alertDlq = new sqs.Queue(this, 'AlertDlq', {
      queueName: 'bms-alert-dlq',
      retentionPeriod: cdk.Duration.days(7),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const alertQueue = new sqs.Queue(this, 'AlertQueue', {
      queueName: 'bms-alert-queue',
      visibilityTimeout: cdk.Duration.seconds(30),
      deadLetterQueue: { queue: alertDlq, maxReceiveCount: 3 },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const alertTopic = new sns.Topic(this, 'AlertTopic', {
      topicName: 'bms-alerts',
    });
    alertTopic.addSubscription(new snsSubscriptions.SqsSubscription(alertQueue));

    // ── S3 + Lake Formation ────────────────────────────────────────────────
    // Lake Formation registration is done ONCE manually after first deploy:
    //   aws lakeformation register-resource --resource-arn <coldBucket.bucketArn> --use-service-linked-role
    // Not managed by CDK because CF cannot delete the SLR on rollback, blocking re-deploys.
    const coldBucket = new s3.Bucket(this, 'ColdStorage', {
      bucketName: `bms-cold-storage-${this.account}-${this.region}`,
      versioned: false,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // ── Timestream for InfluxDB ───────────────────────────────────────────
    const influxSecret = new secretsmanager.Secret(this, 'InfluxAdminPassword', {
      secretName: 'bms-influxdb-admin-password',
      generateSecretString: {
        excludePunctuation: true,
        passwordLength: 20,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const vpc = ec2.Vpc.fromLookup(this, 'DefaultVpc', { isDefault: true });

    const influxSg = new ec2.SecurityGroup(this, 'InfluxSg', {
      vpc,
      description: 'BMS InfluxDB port 8181 (Arrow Flight gRPC)',
      allowAllOutbound: true,
    });
    influxSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8086), 'InfluxDB HTTP');
    influxSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8181), 'InfluxDB v3 Arrow Flight');

    // CfnInfluxDBCluster → AWS::Timestream::InfluxDBCluster → always v3 Core (object storage / Parquet)
    // CfnInfluxDBInstance → AWS::Timestream::InfluxDBInstance → v2.7 only
    // Subnets exclude us-east-1a (use1-az3) which is incompatible with db.influx.medium
    const influxDb = new timestream.CfnInfluxDBCluster(this, 'InfluxDbCluster', {
      name: 'bms-influxdb-v3',
      dbInstanceType: 'db.influx.medium',
      organization: 'bms',
      bucket: 'sensor-readings',
      username: 'admin',
      password: influxSecret.secretValue.unsafeUnwrap(),
      publiclyAccessible: true,
      vpcSubnetIds: [
        'subnet-095b8f10ae30bd5ab', // us-east-1b use1-az4
        'subnet-07b4c89a94276357d', // us-east-1c use1-az1
        'subnet-0eb8827acd30f8dfa', // us-east-1d use1-az6
        'subnet-05b7668c9880501b6', // us-east-1e use1-az2
        'subnet-090230f5b9f8f58b4', // us-east-1f use1-az5
      ],
      vpcSecurityGroupIds: [influxSg.securityGroupId],
      port: 8181,
    });
    influxDb.node.addDependency(influxSecret);

    // ── Lambda shared env ─────────────────────────────────────────────────
    const commonEnv = {
      SENSOR_TABLE: sensorTable.tableName,
      CONNECTIONS_TABLE: connectionsTable.tableName,
      ALERTS_TABLE: alertsTable.tableName,
      SIM_STATE_TABLE: simStateTable.tableName,
      ALERT_TOPIC_ARN: alertTopic.topicArn,
      COLD_BUCKET: coldBucket.bucketName,
      INFLUX_URL: cdk.Fn.join('', ['https://', influxDb.attrEndpoint, ':8181']),
    };

    const backendCode = lambda.Code.fromAsset(path.join(__dirname, '../../backend/dist'));

    // ── Lambdas ───────────────────────────────────────────────────────────
    const simulatorFn = new lambda.Function(this, 'SimulatorFn', {
      functionName: 'bms-simulator',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'simulator.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    const iotIngestFn = new lambda.Function(this, 'IotIngestFn', {
      functionName: 'bms-iot-ingest',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'iot-ingest.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    const wsConnectFn = new lambda.Function(this, 'WsConnectFn', {
      functionName: 'bms-ws-connect',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'ws-connect.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(5),
      environment: commonEnv,
    });

    const wsDisconnectFn = new lambda.Function(this, 'WsDisconnectFn', {
      functionName: 'bms-ws-disconnect',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'ws-disconnect.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(5),
      environment: commonEnv,
    });

    const alertProcessorFn = new lambda.Function(this, 'AlertProcessorFn', {
      functionName: 'bms-alert-processor',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'alert-processor.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    const queryBedrockFn = new lambda.Function(this, 'QueryBedrockFn', {
      functionName: 'bms-query-bedrock',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'query-bedrock.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(30),
      environment: commonEnv,
    });

    const simStartFn = new lambda.Function(this, 'SimStartFn', {
      functionName: 'bms-sim-start',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'sim-start.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    const simStopFn = new lambda.Function(this, 'SimStopFn', {
      functionName: 'bms-sim-stop',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'sim-stop.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    const influxHistoryFn = new lambda.Function(this, 'InfluxHistoryFn', {
      functionName: 'bms-influx-history',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'influxdb-history.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(15),
      environment: commonEnv,
    });

    const getAlertsFn = new lambda.Function(this, 'GetAlertsFn', {
      functionName: 'bms-get-alerts',
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'get-alerts.handler',
      code: backendCode,
      timeout: cdk.Duration.seconds(10),
      environment: commonEnv,
    });

    // ── Step Functions ────────────────────────────────────────────────────
    const generateReadings = new tasks.LambdaInvoke(this, 'GenerateReadings', {
      lambdaFunction: simulatorFn,
      resultPath: sfn.JsonPath.DISCARD,
    });

    const wait3s = new sfn.Wait(this, 'Wait3s', {
      time: sfn.WaitTime.duration(cdk.Duration.seconds(3)),
    });

    const done = new sfn.Succeed(this, 'SimulationDone');

    // Check whether sim-stop deleted the CURRENT item; if gone, exit cleanly.
    const checkRunning = new tasks.DynamoGetItem(this, 'CheckRunning', {
      table: simStateTable,
      key: { pk: tasks.DynamoAttributeValue.fromString('CURRENT') },
      resultPath: '$.state',
      consistentRead: true,
    });

    const shouldContinue = new sfn.Choice(this, 'ShouldContinue')
      .when(sfn.Condition.isPresent('$.state.Item'), generateReadings)
      .otherwise(done);

    const definition = generateReadings.next(wait3s).next(checkRunning).next(shouldContinue);

    const stateMachine = new sfn.StateMachine(this, 'SimulatorSFN', {
      stateMachineName: 'bms-simulator',
      definitionBody: sfn.DefinitionBody.fromChainable(definition),
      stateMachineType: sfn.StateMachineType.EXPRESS,
      timeout: cdk.Duration.hours(1),
      logs: {
        destination: new cdk.aws_logs.LogGroup(this, 'SfnLogs', {
          logGroupName: '/aws/states/bms-simulator',
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        level: sfn.LogLevel.ERROR,
        includeExecutionData: false,
      },
    });

    // ── IAM grants ────────────────────────────────────────────────────────
    sensorTable.grantReadWriteData(simulatorFn);
    sensorTable.grantReadWriteData(iotIngestFn);
    sensorTable.grantReadData(queryBedrockFn);
    connectionsTable.grantReadWriteData(wsConnectFn);
    connectionsTable.grantReadWriteData(wsDisconnectFn);
    connectionsTable.grantReadWriteData(iotIngestFn);
    alertsTable.grantReadWriteData(alertProcessorFn);
    alertsTable.grantReadData(queryBedrockFn);
    alertsTable.grantReadData(getAlertsFn);
    connectionsTable.grantReadData(alertProcessorFn);
    connectionsTable.grantReadData(simStartFn);
    connectionsTable.grantReadData(simStopFn);
    simStateTable.grantReadWriteData(simStartFn);
    simStateTable.grantReadWriteData(simStopFn);
    simStateTable.grantReadData(stateMachine);
    stateMachine.grantStartExecution(simStartFn);
    stateMachine.grantExecution(simStopFn, 'states:StopExecution');
    alertTopic.grantPublish(alertProcessorFn);

    simulatorFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['iot:Publish'],
      resources: ['*'],
    }));

    queryBedrockFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModelWithResponseStream', 'bedrock:InvokeModel'],
      resources: ['*'],
    }));

    iotIngestFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['execute-api:ManageConnections'],
      resources: ['*'],
    }));

    alertProcessorFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['execute-api:ManageConnections'],
      resources: ['*'],
    }));

    simStartFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['execute-api:ManageConnections'],
      resources: ['*'],
    }));

    simStopFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['execute-api:ManageConnections'],
      resources: ['*'],
    }));

    simStartFn.addEnvironment('STATE_MACHINE_ARN', stateMachine.stateMachineArn);
    simStopFn.addEnvironment('STATE_MACHINE_ARN', stateMachine.stateMachineArn);

    // ── DynamoDB Stream → alert processor ────────────────────────────────
    alertProcessorFn.addEventSource(new lambdaEventSources.DynamoEventSource(sensorTable, {
      startingPosition: lambda.StartingPosition.TRIM_HORIZON,
      batchSize: 10,
      bisectBatchOnError: true,
    }));

    // ── IoT Core rule ─────────────────────────────────────────────────────
    const iotRole = new iam.Role(this, 'IotRuleRole', {
      assumedBy: new iam.ServicePrincipal('iot.amazonaws.com'),
    });
    iotIngestFn.grantInvoke(iotRole);

    new iot.CfnTopicRule(this, 'SensorRule', {
      ruleName: 'bms_sensor_ingest',
      topicRulePayload: {
        sql: "SELECT * FROM 'bms/+/sensors'",
        awsIotSqlVersion: '2016-03-23',
        actions: [{
          lambda: { functionArn: iotIngestFn.functionArn },
        }],
        ruleDisabled: false,
      },
    });

    iotIngestFn.addPermission('IotRuleInvoke', {
      principal: new iam.ServicePrincipal('iot.amazonaws.com'),
      sourceArn: `arn:aws:iot:${this.region}:${this.account}:rule/bms_sensor_ingest`,
    });

    // ── API Gateway WebSocket ─────────────────────────────────────────────
    const wsApi = new apigateway.WebSocketApi(this, 'WsApi', {
      apiName: 'bms-websocket',
      connectRouteOptions: {
        integration: new apigatewayIntegrations.WebSocketLambdaIntegration('WsConnect', wsConnectFn),
      },
      disconnectRouteOptions: {
        integration: new apigatewayIntegrations.WebSocketLambdaIntegration('WsDisconnect', wsDisconnectFn),
      },
    });

    const wsStage = new apigateway.WebSocketStage(this, 'WsStage', {
      webSocketApi: wsApi,
      stageName: 'prod',
      autoDeploy: true,
    });

    iotIngestFn.addEnvironment('WS_ENDPOINT', wsStage.callbackUrl);
    alertProcessorFn.addEnvironment('WS_ENDPOINT', wsStage.callbackUrl);
    simStartFn.addEnvironment('WS_ENDPOINT', wsStage.callbackUrl);
    simStartFn.addEnvironment('CONNECTIONS_TABLE', connectionsTable.tableName);
    simStopFn.addEnvironment('WS_ENDPOINT', wsStage.callbackUrl);
    simStopFn.addEnvironment('CONNECTIONS_TABLE', connectionsTable.tableName);

    // ── API Gateway HTTP ──────────────────────────────────────────────────
    const httpApi = new apigateway.HttpApi(this, 'HttpApi', {
      apiName: 'bms-http',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [apigateway.CorsHttpMethod.ANY],
        allowHeaders: ['*'],
      },
    });

    httpApi.addRoutes({
      path: '/simulate/start',
      methods: [apigateway.HttpMethod.POST],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('SimStart', simStartFn),
    });
    httpApi.addRoutes({
      path: '/simulate/stop',
      methods: [apigateway.HttpMethod.POST],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('SimStop', simStopFn),
    });
    httpApi.addRoutes({
      path: '/query',
      methods: [apigateway.HttpMethod.POST],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('QueryBedrock', queryBedrockFn),
    });
    httpApi.addRoutes({
      path: '/readings/influx/{zoneId}',
      methods: [apigateway.HttpMethod.GET],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('InfluxHistory', influxHistoryFn),
    });
    httpApi.addRoutes({
      path: '/alerts',
      methods: [apigateway.HttpMethod.GET],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('GetAlerts', getAlertsFn),
    });

    // ── Outputs ───────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'HttpApiUrl', { value: httpApi.apiEndpoint, exportName: 'BmsHttpApiUrl' });
    new cdk.CfnOutput(this, 'WsApiUrl', { value: wsStage.url, exportName: 'BmsWsApiUrl' });
    new cdk.CfnOutput(this, 'StateMachineArn', { value: stateMachine.stateMachineArn });
    new cdk.CfnOutput(this, 'SensorTableName', { value: sensorTable.tableName });
    new cdk.CfnOutput(this, 'ColdBucket', { value: coldBucket.bucketName });
    new cdk.CfnOutput(this, 'InfluxDbEndpoint', { value: influxDb.attrEndpoint });
    new cdk.CfnOutput(this, 'InfluxDbId', { value: influxDb.attrId });
    new cdk.CfnOutput(this, 'InfluxAuthSecretArn', { value: influxDb.attrInfluxAuthParametersSecretArn });
    new cdk.CfnOutput(this, 'InfluxAdminSecretArn', { value: influxSecret.secretArn });
  }
}
