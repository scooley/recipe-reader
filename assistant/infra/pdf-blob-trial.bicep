targetScope = 'resourceGroup'

param controllerIdentityPrincipalId string
@allowed(['ServicePrincipal', 'User'])
param controllerIdentityPrincipalType string

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'pdf-blob-trial'
  location: 'eastus'
  properties: {
    addressSpace: { addressPrefixes: ['10.243.0.0/16'] }
    subnets: [
      {
        name: 'endpoint'
        properties: {
          addressPrefix: '10.243.1.0/24'
          privateEndpointNetworkPolicies: 'Disabled'
          defaultOutboundAccess: false
        }
      }
    ]
  }
}

module scratch './pdf-scratch.bicep' = {
  name: 'scratch'
  params: {
    location: 'eastus'
    controllerIdentityPrincipalId: controllerIdentityPrincipalId
    controllerIdentityPrincipalType: controllerIdentityPrincipalType
    privateEndpointSubnetId: '${network.id}/subnets/endpoint'
    privateEndpointIp: '10.243.1.4'
  }
}

resource worker 'Microsoft.Network/virtualNetworks/subnets@2024-05-01' = {
  parent: network
  name: 'worker'
  properties: {
    addressPrefix: '10.243.0.0/24'
    defaultOutboundAccess: false
    networkSecurityGroup: { id: scratch.outputs.requiredWorkerNsgId }
    delegations: [
      {
        name: 'aci'
        properties: { serviceName: 'Microsoft.ContainerInstance/containerGroups' }
      }
    ]
  }
}

output scratchAccountName string = scratch.outputs.scratchAccountName
output blobPrivateEndpointId string = scratch.outputs.blobPrivateEndpointId
output workerNsgId string = scratch.outputs.requiredWorkerNsgId
output workerSubnetId string = worker.id
output endpointIp string = scratch.outputs.blobPrivateEndpointIp
