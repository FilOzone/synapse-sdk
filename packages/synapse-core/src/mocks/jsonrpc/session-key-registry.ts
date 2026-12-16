/** biome-ignore-all lint/style/noNonNullAssertion: testing */

import type { ExtractAbiFunction } from 'abitype'
import { decodeFunctionData, encodeAbiParameters, type Hex } from 'viem'
import * as Abis from '../../abis/index.ts'
import type { AbiToType, JSONRPCOptions } from './types.ts'

type authorizationExpiry = ExtractAbiFunction<typeof Abis.sessionKeyRegistry, 'authorizationExpiry'>
type login = ExtractAbiFunction<typeof Abis.sessionKeyRegistry, 'login'>

export interface SessionKeyRegistryOptions {
  authorizationExpiry?: (args: AbiToType<authorizationExpiry['inputs']>) => AbiToType<authorizationExpiry['outputs']>
  login?: (args: AbiToType<login['inputs']>) => AbiToType<login['outputs']>
}

export function sessionKeyRegistryCallHandler(data: Hex, options: JSONRPCOptions): Hex {
  const { functionName, args } = decodeFunctionData({
    abi: Abis.sessionKeyRegistry,
    data: data as Hex,
  })

  if (options.debug) {
    console.debug('Session Key Registry: calling function', functionName, 'with args', args)
  }

  switch (functionName) {
    case 'authorizationExpiry': {
      if (!options.sessionKeyRegistry?.authorizationExpiry) {
        throw new Error('Service Provider Registry: authorizationExpiry is not defined')
      }
      return encodeAbiParameters(
        Abis.sessionKeyRegistry.find((abi) => abi.type === 'function' && abi.name === 'authorizationExpiry')!.outputs,
        options.sessionKeyRegistry.authorizationExpiry(args)
      )
    }
    case 'login': {
      if (!options.sessionKeyRegistry?.login) {
        throw new Error('Session Key Registry: login is not defined')
      }
      return encodeAbiParameters(
        Abis.sessionKeyRegistry.find((abi) => abi.type === 'function' && abi.name === 'login')!.outputs,
        options.sessionKeyRegistry.login(args)
      )
    }
    default: {
      throw new Error(`SessionKeyRegistry: unknown function: ${functionName} with args: ${args}`)
    }
  }
}
