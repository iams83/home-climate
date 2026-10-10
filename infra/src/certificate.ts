import {
  Stack,
  CfnOutput,
  Tags,
  RemovalPolicy,
  aws_route53 as route53,
  aws_certificatemanager as acm,
  type StackProps,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { InfraConfig } from './config.js';
export class CertificateStack extends Stack {
  constructor(scope: Construct, id: string, c: InfraConfig, props: StackProps) {
    super(scope, id, props);
    Tags.of(this).add('Project', c.project.name);
    Tags.of(this).add('Environment', c.environment);
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'SharedZone', {
      zoneName: c.aws.dns.zoneName,
      hostedZoneId: c.aws.dns.hostedZoneId,
    });
    const certificate = new acm.Certificate(this, 'Certificate', {
      domainName: c.names.hostname,
      validation: acm.CertificateValidation.fromDns(zone),
    });
    certificate.applyRemovalPolicy(RemovalPolicy.RETAIN);
    new CfnOutput(this, 'CertificateArn', { value: certificate.certificateArn });
  }
}
