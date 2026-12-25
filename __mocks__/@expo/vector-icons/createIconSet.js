// ADA's module icon font renders through whatever Ionicons mock the test set up, so a test that looks for an icon's
// name or colour sees module icons too. The real one needs expo-asset, which jest cannot resolve here.
import React from 'react'

export default function createIconSet() {
  return function MockIcon(props) {
    const { Ionicons } = require('@expo/vector-icons')
    return <Ionicons {...props} />
  }
}
