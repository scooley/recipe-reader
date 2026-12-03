targetScope = 'resourceGroup'

param location string = resourceGroup().location
param controllerIdentityPrincipalId string

@allowed(['ServicePrincipal', 'User'])
param controllerIdentityPrincipalType string = 'ServicePrincipal'

@description('Separate private-endpoint subnet, not the delegated ACI worker subnet.')
param privateEndpointSubnetId string

@description('Reserved RFC1918 IPv4 address in the private-endpoint subnet. Worker TLS still authenticates the canonical Blob hostname.')
param privateEndpointIp string

var suffix = uniqueString(resourceGroup().id, 'pdf-scratch')

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'rrpdf${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    // The existing API uses authenticated public access; only workers use Private Link.
    publicNetworkAccess: 'Enabled'
  }
}

resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    isVersioningEnabled: false
    deleteRetentionPolicy: { enabled: false }
    containerDeleteRetentionPolicy: { enabled: false }
    changeFeed: { enabled: false }
    restorePolicy: { enabled: false }
  }
}

resource controllerAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, controllerIdentityPrincipalId, 'pdf-scratch-controller')
  scope: storage
  properties: {
    principalId: controllerIdentityPrincipalId
    principalType: controllerIdentityPrincipalType
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
    )
  }
}

resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'rr-pdf-blob-${suffix}'
  location: location
  properties: {
    subnet: { id: privateEndpointSubnetId }
    privateLinkServiceConnections: [
      {
        name: 'blob'
        properties: { privateLinkServiceId: storage.id, groupIds: ['blob'] }
      }
    ]
    ipConfigurations: [
      {
        name: 'blob'
        properties: { groupId: 'blob', memberName: 'blob', privateIPAddress: privateEndpointIp }
      }
    ]
  }
}

var deny = {
  protocol: '*'
  sourceAddressPrefix: '*'
  sourcePortRange: '*'
  destinationPortRange: '*'
  access: 'Deny'
}

resource workerNsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: 'rr-pdf-worker-${suffix}'
  location: location
  properties: {
    securityRules: [
      {
        name: 'allow-private-blob'
        properties: {
          priority: 100
          direction: 'Outbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationAddressPrefix: privateEndpointIp
          destinationPortRange: '443'
        }
      }
      {
        name: 'deny-inbound'
        properties: union(deny, { priority: 100, direction: 'Inbound', destinationAddressPrefix: '*' })
      }
      {
        name: 'deny-platform-dns'
        properties: union(deny, { priority: 110, direction: 'Outbound', destinationAddressPrefix: 'AzurePlatformDNS' })
      }
      {
        name: 'deny-metadata'
        properties: union(deny, { priority: 120, direction: 'Outbound', destinationAddressPrefix: 'AzurePlatformIMDS' })
      }
      {
        name: 'deny-outbound'
        properties: union(deny, { priority: 130, direction: 'Outbound', destinationAddressPrefix: '*' })
      }
    ]
  }
}

output scratchAccountName string = storage.name
output blobPrivateEndpointId string = endpoint.id
output blobPrivateEndpointIp string = privateEndpointIp
output requiredWorkerNsgId string = workerNsg.id
