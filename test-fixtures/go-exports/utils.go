package main

// CalculateTotal adds all numbers
func CalculateTotal(nums []int) int {
	total := 0
	for _, n := range nums {
		total += n
	}
	return total
}

// internalHelper is not exported
func internalHelper() {
	// do something
}
