/* eslint-env jest */
// An iPhone binary without Google's map draws Apple's, whose logo and "Legal" link need more room.
import { describeLogoSpace } from './helpers/exploreMapLogoSpace'

global.__noGoogleLayer = true
describeLogoSpace('ios', 56)
