# PeriscopIQ React Native SDK

The SDK is Zero-ID only and has no persistent storage. It shares the protocol core with the Web
SDK and has no native module or config plugin. Expo managed projects do not need to eject.

See [`docs/sdk/react-native.md`](../../docs/sdk/react-native.md) for context requirements,
AppState lifecycle integration, React Navigation callbacks and conformance instructions.

The npm release workflow is manual and disabled unless the repository variable
`REACT_NATIVE_SDK_PUBLISH_ENABLED` is set to `true`. npm publishing credentials and the decision
to enable publishing are owner actions.
