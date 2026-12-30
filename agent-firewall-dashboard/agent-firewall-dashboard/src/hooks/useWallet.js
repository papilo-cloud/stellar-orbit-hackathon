// import { useCallback, useState } from 'react'
// import { connectWallet } from '@/lib/wallet'

// export function useWallet() {
//   const [publicKey, setPublicKey] = useState(null)
//   const [connecting, setConnecting] = useState(false)
//   const [error, setError] = useState(null)

//   const connect = useCallback(async () => {
//     setConnecting(true)
//     setError(null)
//     try {
//       const { publicKey } = await connectWallet()
//       setPublicKey(publicKey)
//     } catch (err) {
//       setError(err.message)
//     } finally {
//       setConnecting(false)
//     }
//   }, [])

//   return { publicKey, connecting, error, connect }
// }
import { useSyncExternalStore } from 'react'
import { connectWallet } from '@/lib/wallet'

// One shared wallet state for the whole app (NavBar, PolicyEditor, SetupPanel).
let state = { publicKey: null, connecting: false, error: null }
const listeners = new Set()

function set(patch) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const getSnapshot = () => state

async function connect() {
  set({ connecting: true, error: null })
  try {
    const { publicKey } = await connectWallet()
    set({ publicKey })
  } catch (err) {
    set({ error: err.message })
  } finally {
    set({ connecting: false })
  }
}

export function useWallet() {
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { ...s, connect }
}