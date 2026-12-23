import type { Assert, Equal } from './adminApi.types.type-test'
import type { EcosystemType } from './ecosystemTypes'
import type { CatalogEcosystemId } from './generated/ecosystemCatalog'

type AdapterAlias = 'pip' | 'goproxy' | 'crates'

export type EcosystemTypeContract = Assert<Equal<EcosystemType, CatalogEcosystemId | AdapterAlias>>
