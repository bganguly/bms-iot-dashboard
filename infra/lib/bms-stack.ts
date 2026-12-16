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
import * as cr from 'aws-cdk-lib/custom-resources';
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

    // ── InfluxDB target: 'aws' (Timestream) or 'cloud' (InfluxDB Cloud Serverless) ──
    const influxTarget = this.node.tryGetContext('influxTarget') ?? 'cloud';
    const influxCloudUrl = this.node.tryGetContext('influxCloudUrl') ?? '';
    const influxCloudToken = this.node.tryGetContext('influxCloudToken') ?? '';
    const influxDatabase = this.node.tryGetContext('influxDatabase') ?? 'sensor-readings';

    // ── Timestream for InfluxDB (aws target only) ─────────────────────────
    // Use the same subnets + default SG that the AWS console used for successful single-node creation.
    // us-east-1d + us-east-1e subnets; default VPC SG (sg-03e565ddd9bc960e4).

    // AwsCustomResource + Provider pattern: creates a single-node v3 Core cluster by calling
    // the timestream-influxdb API directly without 'deploymentType'.
    // CFN's CfnInfluxDBCluster forces MULTI_NODE_READ_REPLICAS (expensive); omitting deploymentType
    // via the raw API defaults to single-node (~$375/mo vs ~$1100+/mo).
    const influxEventFn = influxTarget === 'aws' ? new lambda.Function(this, 'InfluxClusterEventFn', {
      functionName: 'bms-influx-cluster-event',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'index.on_event',
      timeout: cdk.Duration.seconds(60),
      code: lambda.Code.fromInline([
        'import boto3',
        '',
        'def on_event(event, context):',
        '    props = event.get("ResourceProperties", {})',
        '    client = boto3.client("timestream-influxdb")',
        '    rt = event["RequestType"]',
        '    if rt == "Create":',
        '        resp = client.create_db_cluster(',
        '            name="bms-influxdb-v3",',
        '            dbInstanceType="db.influx.medium",',
        '            dbParameterGroupIdentifier="InfluxDBV3Core",',
        '            networkType="IPV4",',
        '            publiclyAccessible=True,',
        '            port=8181,',
        '            vpcSubnetIds=__import__("json").loads(props["vpcSubnetIds"]),',
        '            vpcSecurityGroupIds=__import__("json").loads(props["vpcSecurityGroupIds"]),',
        '        )',
        '        return {"PhysicalResourceId": resp["dbClusterId"]}',
        '    if rt == "Delete":',
        '        try:',
        '            client.delete_db_cluster(dbClusterId=event["PhysicalResourceId"])',
        '        except client.exceptions.ResourceNotFoundException:',
        '            pass',
        '        return {"PhysicalResourceId": event["PhysicalResourceId"]}',
        '    return {"PhysicalResourceId": event["PhysicalResourceId"]}',
      ].join('\n')),
    }) : undefined;

    const influxIsCompleteFn = influxTarget === 'aws' ? new lambda.Function(this, 'InfluxClusterIsCompleteFn', {
      functionName: 'bms-influx-cluster-poll',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'index.is_complete',
      timeout: cdk.Duration.seconds(30),
      code: lambda.Code.fromInline([
        'import boto3',
        '',
        'def is_complete(event, context):',
        '    client = boto3.client("timestream-influxdb")',
        '    cid = event["PhysicalResourceId"]',
        '    if event["RequestType"] == "Delete":',
        '        try:',
        '            client.get_db_cluster(dbClusterId=cid)',
        '            return {"IsComplete": False}',
        '        except client.exceptions.ResourceNotFoundException:',
        '            return {"IsComplete": True}',
        '    resp = client.get_db_cluster(dbClusterId=cid)',
        '    status = resp.get("status", "")',
        '    if status == "AVAILABLE":',
        '        return {',
        '            "IsComplete": True,',
        '            "Data": {',
        '                "Endpoint": resp.get("endpoint", ""),',
        '                "InfluxAuthSecretArn": resp.get("influxAuthParametersSecretArn", ""),',
        '                "ClusterId": cid,',
        '            },',
        '        }',
        '    if status in ("FAILED", "DELETED", "REBOOT_FAILED", "RESTORE_FAILED"):',
        '        raise Exception(f"Cluster in terminal state: {status}")',
        '    return {"IsComplete": False}',
      ].join('\n')),
    }) : undefined;

    if (influxEventFn) {
      influxEventFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ['timestream-influxdb:*'],
        resources: ['*'],
      }));
      influxEventFn.addToRolePolicy(new iam.PolicyStatement({
        actions: [
          'ec2:Describe*',
          'ec2:CreateNetworkInterface', 'ec2:DeleteNetworkInterface',
          'ec2:CreateNetworkInterfacePermission', 'ec2:CreateTags',
        ],
        resources: ['*'],
      }));
    }

    if (influxIsCompleteFn) {
      influxIsCompleteFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ['timestream-influxdb:GetDbCluster'],
        resources: ['*'],
      }));
    }

    const influxProvider = influxEventFn && influxIsCompleteFn
      ? new cr.Provider(this, 'InfluxClusterProvider', {
          onEventHandler: influxEventFn,
          isCompleteHandler: influxIsCompleteFn,
          queryInterval: cdk.Duration.seconds(30),
          totalTimeout: cdk.Duration.minutes(30),
        })
      : undefined;

    const influxDb = influxProvider
      ? new cdk.CustomResource(this, 'InfluxDbCluster', {
          serviceToken: influxProvider.serviceToken,
          properties: {
            vpcSubnetIds: JSON.stringify(['subnet-0eb8827acd30f8dfa', 'subnet-05b7668c9880501b6']),
            vpcSecurityGroupIds: JSON.stringify(['sg-03e565ddd9bc960e4']),
          },
        })
      : undefined;

    // ── Lambda shared env ─────────────────────────────────────────────────
    const influxUrl = influxTarget === 'aws' && influxDb
      ? cdk.Fn.join('', ['https://', influxDb.getAttString('Endpoint'), ':8181'])
      : influxCloudUrl;

    const commonEnv: Record<string, string> = {
      SENSOR_TABLE: sensorTable.tableName,
      CONNECTIONS_TABLE: connectionsTable.tableName,
      ALERTS_TABLE: alertsTable.tableName,
      SIM_STATE_TABLE: simStateTable.tableName,
      ALERT_TOPIC_ARN: alertTopic.topicArn,
      COLD_BUCKET: coldBucket.bucketName,
      INFLUX_URL: influxUrl,
      INFLUX_DATABASE: influxDatabase,
    };

    if (influxTarget === 'cloud' && influxCloudToken) {
      commonEnv['INFLUX_TOKEN'] = influxCloudToken;
    }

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
    alertsTable.grantReadWriteData(getAlertsFn);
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
      methods: [apigateway.HttpMethod.GET, apigateway.HttpMethod.DELETE],
      integration: new apigatewayIntegrations.HttpLambdaIntegration('GetAlerts', getAlertsFn),
    });

    // ── Outputs ───────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'HttpApiUrl', { value: httpApi.apiEndpoint, exportName: 'BmsHttpApiUrl' });
    new cdk.CfnOutput(this, 'WsApiUrl', { value: wsStage.url, exportName: 'BmsWsApiUrl' });
    new cdk.CfnOutput(this, 'StateMachineArn', { value: stateMachine.stateMachineArn });
    new cdk.CfnOutput(this, 'SensorTableName', { value: sensorTable.tableName });
    new cdk.CfnOutput(this, 'ColdBucket', { value: coldBucket.bucketName });
    if (influxTarget === 'aws' && influxDb) {
      new cdk.CfnOutput(this, 'InfluxDbEndpoint', { value: influxDb.getAttString('Endpoint') });
      new cdk.CfnOutput(this, 'InfluxDbId', { value: influxDb.getAttString('ClusterId') });
      new cdk.CfnOutput(this, 'InfluxAuthSecretArn', { value: influxDb.getAttString('InfluxAuthSecretArn') });
    }
  }
}
