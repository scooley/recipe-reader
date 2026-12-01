targetScope = 'resourceGroup'

@description('Deploy only in the dedicated PDF worker resource group, with its separate scratch account.')
param location string = resourceGroup().location

param environmentId string

@description('Immutable Deno image built with --target pdf-cleanup; no browser bundle build or PDF parser execution is needed.')
param image string

param registryName string
param registryResourceGroup string
param scratchAccountName string

@description('Opt-in only after synthetic orphan cleanup and least-privilege checks. False creates a manual-only job.')
param enableSchedule bool = false

var suffix = uniqueString(resourceGroup().id, 'pdf-cleanup')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'rr-pdf-cleanup-${suffix}'
  location: location
}

resource scratch 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: scratchAccountName
}

resource registry 'Microsoft.ContainerRegistry/registries@2025-04-01' existing = {
  name: registryName
  scope: resourceGroup(registryResourceGroup)
}

resource containerRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'pdf-container-retirement')
  properties: {
    roleName: 'PDF scratch container retirement ${suffix}'
    description: 'List/read container metadata and delete containers; cannot read/write blobs or mint SAS.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.Storage/storageAccounts/blobServices/containers/read'
          'Microsoft.Storage/storageAccounts/blobServices/containers/delete'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
  }
}

resource groupRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'pdf-group-retirement')
  properties: {
    roleName: 'PDF worker group retirement ${suffix}'
    description: 'Inspect and delete ACI groups only; cannot create groups, execute commands or change policy.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.ContainerInstance/containerGroups/read'
          'Microsoft.ContainerInstance/containerGroups/delete'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
  }
}

resource containerAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(scratch.id, identity.id, containerRole.id)
  scope: scratch
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: containerRole.id
  }
}

resource groupAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, identity.id, groupRole.id)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: groupRole.id
  }
}

module imageAccess './pdf-cleanup-acr.bicep' = {
  name: 'pdf-cleanup-acr-${suffix}'
  scope: resourceGroup(registryResourceGroup)
  params: {
    registryName: registryName
    principalId: identity.properties.principalId
  }
}

resource job 'Microsoft.App/jobs@2025-01-01' = {
  name: 'rr-pdf-cleanup-${suffix}'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      replicaTimeout: 60
      replicaRetryLimit: 0
      triggerType: enableSchedule ? 'Schedule' : 'Manual'
      ...(enableSchedule
        ? {
            scheduleTriggerConfig: { cronExpression: '* * * * *', parallelism: 1, replicaCompletionCount: 1 }
          }
        : {
            manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
          })
      registries: [{ server: registry.properties.loginServer, identity: identity.id }]
    }
    template: {
      containers: [
        {
          name: 'cleanup'
          image: image
          command: ['deno']
          args: [
            'run'
            '--cached-only'
            '--frozen'
            '--allow-net'
            '--allow-env'
            '--allow-sys=osRelease'
            '--allow-read=/app,/deno-dir'
            '/app/src/pdf-cleanup-main.ts'
          ]
          env: [
            { name: 'PDF_CLEANUP_IDENTITY_CLIENT_ID', value: identity.properties.clientId }
            { name: 'PDF_SCRATCH_ACCOUNT', value: scratch.name }
            { name: 'AZURE_SUBSCRIPTION_ID', value: subscription().subscriptionId }
            { name: 'PDF_WORKER_RESOURCE_GROUP', value: resourceGroup().name }
          ]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
        }
      ]
    }
  }
  dependsOn: [containerAccess, groupAccess, imageAccess]
}

output cleanupJobName string = job.name
output cleanupIdentityId string = identity.id
output scheduled bool = enableSchedule
