package server

// What the tests of this package let through, apart from the tests, so that make verify shows every change here
// to the owner (gate/S29). Add no list like this anywhere else.

// Each of these answers anybody on the network. A reviewer reads why before one is added.
var open = map[string]string{
	"GET /api/health":          "says that the program and the database work, and their versions",
	"POST /api/device/sign-in": "there is no other way in. It takes a name and a password, says the same for every wrong one, and is slowed down (SYS-03/S5, S6)",
}
